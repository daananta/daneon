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
  isMultiTokenComparePrompt,
  isRwaTokenSymbol,
  isUnleveragedLpVsHodlPrompt,
  isVietnamesePrompt,
  resolveIntentWithMarketPrices,
  resolveNodeCompareConfig,
  type PromptIntentContext,
} from "./intent";
import { materializeActionPlan } from "./materialize";
import {
  attachHistoricalBacktestIfAvailable,
  buildEvidenceMarketContext,
  buildQuickVerdictGenUiSpec,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
} from "./presets";
import {
  type AgentToolRunner,
  buildSafePriceMap,
  isCrossAssetGoldOrRwaQuotedPool,
  isTrustedPoolForBaseSymbol,
  resolvePoolByAddress,
  selectBestPoolForSymbol,
} from "./tools";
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
  const isVi =
    params.isVi ??
    (params.intentCtx ? params.intentCtx.locale === "vi" : isVietnamesePrompt(prompt));

  const baseIntentCtx =
    params.intentCtx ??
    classifyPromptIntent(prompt, currentGraph, { locale: isVi ? "vi" : "en" });
  const rawMentionedToken =
    baseIntentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
  const mentionedToken =
    rawMentionedToken &&
    /^(?:jitosol|msol|bsol)$/i.test(rawMentionedToken)
      ? "SOL"
      : (!rawMentionedToken || rawMentionedToken.toUpperCase() === "PAXG") &&
          baseIntentCtx.flags.hasLiquidStaking
        ? "SOL"
        : rawMentionedToken;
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
          p !== null && isTrustedPoolForBaseSymbol(p, mentionedToken)
      ) ?? null;
  }

  const isSwitchingToken =
    Boolean(mentionedToken) &&
    matchedExistingBoardPool === null &&
    currentPoolMeta !== null &&
    mentionedToken!.toUpperCase() !== currentPoolMeta.baseSymbol.toUpperCase() &&
    !/sập|crash|shock|drops?|falls?|plunge|phòng vệ/i.test(lower);

  const isEmptyOrNewAnalysis = currentGraph.nodes.length === 0 || isSwitchingToken;

  const isMultiCompare =
    isMultiTokenComparePrompt(prompt) ||
    inferFollowUpNodeKind(lower) === "multi-compare";
  const explicitForkIntent =
    !isMultiCompare &&
    /tách\s*(?:thêm\s*)?2\s*nhánh|2\s*nhánh|rẽ nhánh|what[\s-]?if\s+(?:branch|compare|comparison|fork|scenarios?)|\bbranch(?:es)?\b|\bfork\b|tight\s+vs\s+wide|spot\s+vs\s+lp|mua thẳng\s+vs|đọ\s+mua/i.test(
      lower
    );
  const rawBranchIntent =
    !isMultiCompare && (explicitForkIntent || /so sánh|\bcompare\b/i.test(lower));

  // 1. Ensure live pool data is fetched first (strict base-symbol match & block cross-asset gold-quoted leaks like ORCA/XAUt0)
  if (
    mentionedToken &&
    runner.evidence.primaryPool &&
    !isTrustedPoolForBaseSymbol(runner.evidence.primaryPool, mentionedToken)
  ) {
    const cachedPrimary = selectBestPoolForSymbol(runner.evidence.pools, mentionedToken);
    if (cachedPrimary) {
      runner.evidence.primaryPool = cachedPrimary;
    } else if (
      isSwitchingToken ||
      isEmptyOrNewAnalysis ||
      isCrossAssetGoldOrRwaQuotedPool(runner.evidence.primaryPool) ||
      baseIntentCtx.primaryIntent === "multi-protocol-chain"
    ) {
      await runner.searchCoinGeckoPools({
        query: mentionedToken,
        preset: isRwaTokenSymbol(mentionedToken) ? "rwa" : "top-solana",
      });
      const freshMatch = selectBestPoolForSymbol(runner.evidence.pools, mentionedToken);
      runner.evidence.primaryPool = freshMatch;
    }
  }

  if (!runner.evidence.primaryPool) {
    if (
      matchedExistingBoardPool &&
      (!mentionedToken || isTrustedPoolForBaseSymbol(matchedExistingBoardPool, mentionedToken))
    ) {
      runner.evidence.primaryPool = matchedExistingBoardPool;
      runner.evidence.pools = [matchedExistingBoardPool];
    } else if (isEmptyOrNewAnalysis && mentionedToken) {
      await runner.searchCoinGeckoPools({
        query: mentionedToken,
        preset: isRwaTokenSymbol(mentionedToken) ? "rwa" : "top-solana",
      });
      const freshMatch = selectBestPoolForSymbol(runner.evidence.pools, mentionedToken);
      if (freshMatch) {
        runner.evidence.primaryPool = freshMatch;
      } else if (
        runner.evidence.primaryPool &&
        !isTrustedPoolForBaseSymbol(runner.evidence.primaryPool, mentionedToken)
      ) {
        runner.evidence.primaryPool = null;
      }
    } else if (
      currentPoolMeta &&
      (!mentionedToken || isTrustedPoolForBaseSymbol(currentPoolMeta, mentionedToken))
    ) {
      runner.evidence.primaryPool = currentPoolMeta;
      runner.evidence.pools = [currentPoolMeta];
    } else {
      const lookupSym = mentionedToken || "SOL";
      await runner.searchCoinGeckoPools({
        query: lookupSym,
        preset: isRwaTokenSymbol(lookupSym) ? "rwa" : "top-solana",
      });
      const freshMatch = selectBestPoolForSymbol(runner.evidence.pools, lookupSym);
      if (freshMatch) {
        runner.evidence.primaryPool = freshMatch;
      } else if (
        runner.evidence.primaryPool &&
        !isTrustedPoolForBaseSymbol(runner.evidence.primaryPool, lookupSym)
      ) {
        runner.evidence.primaryPool = null;
      }
    }
  }

  const candidatePool = runner.evidence.primaryPool;
  const pool =
    candidatePool &&
    (!mentionedToken || isTrustedPoolForBaseSymbol(candidatePool, mentionedToken))
      ? candidatePool
      : null;
  const priceMap = buildSafePriceMap([
    ...(pool ? [pool] : []),
    ...(currentPoolMeta ? [currentPoolMeta] : []),
    ...runner.evidence.pools,
  ]);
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
  }): string => {
    const notice = buildFallbackNotice(opts.tier);
    if (notice?.isFallback) {
      if (opts.tier === "composable-fallback") {
        return isVi
          ? `${opts.title} (${opts.pillSummary}).`
          : `${opts.title} (${opts.pillSummary}).`;
      }
      if (notice.reason === "no_api_key") {
        return isVi
          ? `${opts.title} (${opts.pillSummary}) — đang dùng mô hình tính toán cục bộ.`
          : `${opts.title} (${opts.pillSummary}) — loaded local quant model.`;
      }
      return isVi
        ? `${opts.title} (${opts.pillSummary}) — mở cấu hình cục bộ, bấm Thử lại nếu cần tính lại.`
        : `${opts.title} (${opts.pillSummary}) — loaded local model; click Retry to regenerate.`;
    }
    return `${opts.title} (${opts.pillSummary}).`;
  };

  const bespokeMatch = detectBespokeGenUiFallback(
    prompt,
    pool,
    runner.evidence,
    resolvedIntentCtx,
  );
  const isBranchIntent =
    rawBranchIntent &&
    !isMultiCompare &&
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
        ? `So sánh 2 nhánh ${pool?.baseSymbol ?? "SOL"} ($${capitalUsd.toLocaleString("en-US")}${vol ? `, σ 90 ngày ${vol.sigmaAnnualPct}%/năm` : ""}).`
        : `Comparing 2 ${pool?.baseSymbol ?? "SOL"} branches ($${capitalUsd.toLocaleString("en-US")}${vol ? `, 90d σ ${vol.sigmaAnnualPct}%/yr` : ""}).`,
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
              agentReasoning: `Stress ${effectiveOverrides.shockPct ?? -25}% SOL · 30% Hedge`,
              params: { capitalUsd, shockPct: effectiveOverrides.shockPct ?? -25, hedgeShiftPct: 30 },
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
              agentReasoning: `Stress ${effectiveOverrides.shockPct ?? -25}% SOL · 20% Hedge`,
              params: { capitalUsd, shockPct: effectiveOverrides.shockPct ?? -25, hedgeShiftPct: 20 },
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
              params: {
                capitalUsd,
                rangeMinPct: -8,
                rangeMaxPct: 10,
                shockPct: effectiveOverrides.shockPct ?? -25,
                hedgeShiftPct: 20,
              },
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
              params: {
                capitalUsd,
                rangeMinPct: -25,
                rangeMaxPct: 35,
                shockPct: effectiveOverrides.shockPct ?? -25,
                hedgeShiftPct: 35,
              },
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
            ? `Đã cập nhật vốn lên $${capitalUsd.toLocaleString("en-US")}.`
            : `Updated capital to $${capitalUsd.toLocaleString("en-US")}.`,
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
              prompt,
              capitalUsd,
              stopLossPct:
                effectiveOverrides.stopLossPct ?? resolvedIntentCtx.params.stopLossPct ?? undefined,
              takeProfitPct:
                effectiveOverrides.takeProfitPct ??
                resolvedIntentCtx.params.takeProfitPct ??
                undefined,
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
        (resolvedIntentCtx.flags.hasHistoricalBacktest ||
          (!resolvedIntentCtx.flags.hasLeverageOrBorrow &&
            isUnleveragedLpVsHodlPrompt(prompt, resolvedIntentCtx.params)))
      ) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
      const enrichedSpec = resolvedIntentCtx.flags.hasHistoricalBacktest
        ? attachHistoricalBacktestIfAvailable(
            bespokeGenUi.spec,
            runner.evidence,
            pool,
            isVi,
            { explicitlyRequested: true },
          )
        : bespokeGenUi.spec;
      const marketCtx = buildEvidenceMarketContext(runner.evidence, pool);
      const evaluated = evaluateGenUiApp(enrichedSpec, undefined, marketCtx);
      const pillSummary = evaluated.primaryPill
        ? `${evaluated.primaryPill.label}: ${evaluated.primaryPill.value}`
        : enrichedSpec.badge;
      const genUiPlan: LlmActionPlan = {
        action: "tail_chain",
        reply: buildHonestGenUiReply({
          title: bespokeGenUi.title,
          pillSummary,
          tier: resolvedTier,
        }),
        newNodes: [
          {
            kind: "genui-app",
            title: bespokeGenUi.title,
            edgeLabel: bespokeGenUi.edgeLabel,
            agentReasoning: pillSummary,
            poolAddress: pool?.address || currentRootAddress,
            params: { capitalUsd },
            genUiApp: enrichedSpec,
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
          ? `${calcTitle} (${pool?.baseSymbol ?? "SOL"}): ${solved.primaryPill} (${solved.detailLine}).`
          : `${calcTitle} (${pool?.baseSymbol ?? "SOL"}): ${solved.primaryPill} (${solved.detailLine}).`,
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
    const compareCfg =
      followKind === "multi-compare"
        ? resolveNodeCompareConfig({ kind: "multi-compare", title: "" }, prompt, isVi)
        : undefined;
    const nodeTitle =
      followKind === "multi-compare"
        ? compareCfg?.title || NODE_KIND_META["multi-compare"].defaultTitle
        : followKind === "clmm-monte-carlo"
          ? "30d CLMM Barrier Lab"
          : NODE_KIND_META[followKind].defaultTitle;

    const tailPlan: LlmActionPlan = {
      action: "tail_chain",
      reply: isVi
        ? `Đã mở ${nodeTitle}${vol ? ` (σ 90 ngày ${vol.sigmaAnnualPct}%/năm, VaR95 ${vol.var95Pct}%)` : ""}.`
        : `Opened ${nodeTitle}${vol ? ` (90d σ ${vol.sigmaAnnualPct}%/yr, VaR95 ${vol.var95Pct}%)` : ""}.`,
      newNodes: [
        {
          kind: followKind,
          title: nodeTitle,
          edgeLabel:
            followKind === "stress-hedge"
              ? `Shock ${effectiveOverrides.shockPct ?? -25}%`
              : NODE_KIND_META[followKind].shortLabel,
          poolAddress: pool?.address || currentRootAddress,
          ...(compareCfg ? { compareConfig: compareCfg } : {}),
          params: {
            capitalUsd,
            ...(vol
              ? {
                  rangeMinPct: effectiveOverrides.rangeMinPct ?? vol.suggestedRangeMinPct,
                  rangeMaxPct: effectiveOverrides.rangeMaxPct ?? vol.suggestedRangeMaxPct,
                }
              : {}),
            ...(effectiveOverrides.shockPct !== undefined
              ? { shockPct: effectiveOverrides.shockPct }
              : {}),
            ...(effectiveOverrides.hedgeShiftPct !== undefined
              ? { hedgeShiftPct: effectiveOverrides.hedgeShiftPct }
              : {}),
            horizonDays: effectiveOverrides.horizonDays ?? 30,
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
            prompt,
            capitalUsd,
            stopLossPct:
              effectiveOverrides.stopLossPct ?? resolvedIntentCtx.params.stopLossPct ?? undefined,
            takeProfitPct:
              effectiveOverrides.takeProfitPct ??
              resolvedIntentCtx.params.takeProfitPct ??
              undefined,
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
        }),
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: "genui-app",
            title: emptyBespokeGenUi.title,
            edgeLabel: emptyBespokeGenUi.edgeLabel,
            agentReasoning: pillSummary,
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
          ? `${sym} · ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`
          : `${sym} · ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`,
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
  if (
    emptyFollowKind === "whale-catalyst" ||
    emptyFollowKind === "multi-compare" ||
    emptyFollowKind === "stress-hedge"
  ) {
    const isWhale = emptyFollowKind === "whale-catalyst";
    const isStress = emptyFollowKind === "stress-hedge";
    const compareCfg =
      emptyFollowKind === "multi-compare"
        ? resolveNodeCompareConfig({ kind: "multi-compare", title: "" }, prompt, isVi)
        : undefined;
    const shockVal = effectiveOverrides.shockPct ?? -25;
    const nodeTitle = isWhale
      ? isVi
        ? `Cá voi & Nến đột biến · ${sym}`
        : `Whale Activity · ${sym}`
      : isStress
        ? isVi
          ? `Sốc giá ${sym} (${shockVal}%)`
          : `${sym} Shock Stress (${shockVal}%)`
        : compareCfg?.title || NODE_KIND_META["multi-compare"].defaultTitle;
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isWhale
          ? isVi
            ? `Cá voi & nến đột biến ${sym}: Top 3 ví gom ròng và các mốc biến động 15m.`
            : `${sym} whale & 15m spike activity loaded.`
          : isStress
            ? isVi
              ? `Mô phỏng cú sốc ${sym} ${shockVal}% và khiên phòng vệ PAXG/USDC.`
              : `Loaded ${sym} ${shockVal}% shock stress & PAXG/USDC shield model.`
            : isVi
              ? `So sánh đa token Solana: biểu đồ nến, RSI-14, Vol/TVL và Top 10 ví.`
              : `Multi-token Solana comparison loaded (charts, RSI-14, Vol/TVL, Top-10 holders).`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: {
              capitalUsd,
              ...(effectiveOverrides.shockPct !== undefined
                ? { shockPct: effectiveOverrides.shockPct }
                : {}),
            },
          },
          {
            kind: emptyFollowKind,
            title: nodeTitle,
            edgeLabel: isStress
              ? `Shock ${shockVal}%`
              : NODE_KIND_META[emptyFollowKind].shortLabel,
            poolAddress: pool?.address,
            ...(compareCfg ? { compareConfig: compareCfg } : {}),
            params: {
              capitalUsd,
              ...(effectiveOverrides.shockPct !== undefined
                ? { shockPct: effectiveOverrides.shockPct }
                : {}),
              ...(effectiveOverrides.hedgeShiftPct !== undefined
                ? { hedgeShiftPct: effectiveOverrides.hedgeShiftPct }
                : {}),
            },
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
        ? `${sym} (${formatUsdCompact(pool?.reserveUsd ?? 0)} TVL): ${delegateNote}${top10Note}. Đã mở kiểm tra hợp đồng và mô phỏng phòng thủ cùng PAXG/USDC.`
        : `${sym} (${formatUsdCompact(pool?.reserveUsd ?? 0)} TVL): ${delegateNote}${top10Note}. Opened contract check and PAXG/USDC hedge model.`,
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
          agentReasoning: `${delegateNote}${top10Note}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "rwa-basket",
          title: `${sym} + PAXG RWA Basket`,
          edgeLabel: "90d Basket",
          agentReasoning: "RWA hedge 30% PAXG / 20% USDC",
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
        ? `${sym} thanh khoản mỏng (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}): trượt giá $${capitalUsd.toLocaleString("en-US")} khoảng ${jupPct.toFixed(2)}% qua Jupiter (${poolPct.toFixed(2)}% đơn pool${splits > 1 ? `, nên chia ${splits} lệnh` : ""}).`
        : `${sym} thin liquidity (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}): $${capitalUsd.toLocaleString("en-US")} impact ${jupPct.toFixed(2)}% via Jupiter (${poolPct.toFixed(2)}% single-pool${splits > 1 ? `, split ${splits}x` : ""}).`,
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
          agentReasoning: `${risk?.unified.verdict ?? "Caution"} · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "jupiter-routing",
          title: `Jupiter Route (${formatUsdCompact(capitalUsd)})`,
          edgeLabel: `Impact ${jupPct.toFixed(2)}%`,
          agentReasoning: `Slippage ${jupPct.toFixed(2)}% (pool ${poolPct.toFixed(2)}%)${splits > 1 ? ` · Split ${splits}x` : ""}`,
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
        ? `${sym}/${pool?.quoteSymbol ?? "USDC"} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, trượt giá ${jupPct.toFixed(2)}%): mở mô phỏng CLMM theo biến động 90 ngày (σ ${vol?.sigmaAnnualPct ?? 72}%/năm, khung ${minPct}%/+${maxPct}%).`
        : `${sym}/${pool?.quoteSymbol ?? "USDC"} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, ${jupPct.toFixed(2)}% slippage): opened 90d-vol CLMM model (σ ${vol?.sigmaAnnualPct ?? 72}%/yr, ${minPct}%/+${maxPct}%).`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Anchor`,
          agentReasoning: `Clean SPL · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · Impact ${jupPct.toFixed(2)}%`,
          poolAddress: pool?.address,
          params: {
            capitalUsd,
            rangeMinPct: minPct,
            rangeMaxPct: maxPct,
            ...(effectiveOverrides.shockPct !== undefined
              ? { shockPct: effectiveOverrides.shockPct }
              : {}),
          },
        },
        {
          kind: "clmm-monte-carlo",
          title: `${sym} CLMM Monte Carlo Lab`,
          edgeLabel: `${minPct}%/+${maxPct}% LP`,
          agentReasoning: `Clean deep major · 90d σ ${vol?.sigmaAnnualPct ?? 72}% → [${minPct}%, +${maxPct}%]`,
          poolAddress: pool?.address,
          params: {
            capitalUsd,
            rangeMinPct: minPct,
            rangeMaxPct: maxPct,
            horizonDays: 30,
            ...(effectiveOverrides.shockPct !== undefined
              ? { shockPct: effectiveOverrides.shockPct }
              : {}),
          },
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
