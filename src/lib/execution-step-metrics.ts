import { z } from "zod";
import {
  isExternalManualExecutionStep,
  isKaminoBorrowAction,
  isStableSymbol,
  isStableMint,
  resolveLiveStepMetrics,
} from "./execution-flow";
import type { ExecutionFlowConfig } from "./execution-flow";
import { buildGenUiMarketContext, evaluateGenUiApp } from "./genui-engine";
import { USDC_MINT } from "./solana-assets";
import type { SolanaPool } from "./types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export function cleanLpBaseSymbol(symbol: string | null | undefined, fallback = "SOL"): string {
  const raw = (symbol ?? "").trim();
  if (!raw) return fallback;
  if (raw.includes("/")) return raw.split("/")[0].trim() || fallback;
  return raw;
}

/**
 * Detects when LLM-authored `rangeLowFormula`/`rangeHighFormula` emitted dollar
 * price bounds (`pa`, `pb`, e.g. `$51.23` / `$69.31` around SOL `$60.27`) instead
 * of percentage offsets, and converts them to true `%` offsets (`±15%`).
 */
export function normalizeLpRangePctBounds(params: {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
  lowerRangeFormula?: string;
  upperRangeFormula?: string;
  spotPriceUsd?: number;
  textHint?: string;
}): {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
} {
  let { rangePct, lowerRangePct, upperRangePct } = params;
  const spot = params.spotPriceUsd;

  if (
    lowerRangePct !== undefined &&
    upperRangePct !== undefined &&
    Number.isFinite(lowerRangePct) &&
    Number.isFinite(upperRangePct) &&
    lowerRangePct > 0 &&
    upperRangePct > 0
  ) {
    if (
      typeof spot === "number" &&
      Number.isFinite(spot) &&
      spot > 0 &&
      lowerRangePct < spot &&
      upperRangePct > spot
    ) {
      const formulaText = `${params.lowerRangeFormula ?? ""} ${params.upperRangeFormula ?? ""}`;
      const formulaExplicitlyPrice =
        /\b(?:pa|pb|priceLow|priceHigh|lowerPrice|upperPrice|minPrice|maxPrice|pLower|pUpper|pMin|pMax|rangeLowPrice|rangeHighPrice)\b|(?:spotPrice|entryPrice|currentPrice|price)\s*\*/i.test(
          formulaText
        );
      const formulaExplicitlyPct =
        !formulaExplicitlyPrice &&
        /\b(?:pct|percent|rangePct|rangeMinPct|rangeMaxPct|lowerRangePct|upperRangePct|rangeLowPct|rangeHighPct)\b/i.test(
          formulaText
        );
      const impossibleLowerPct = lowerRangePct >= 95;
      const convLow = ((spot - lowerRangePct) / spot) * 100;
      const convHigh = ((upperRangePct - spot) / spot) * 100;

      const textHint = params.textHint ?? "";
      const symPctMatch = textHint.match(/±\s*(\d+(?:\.\d+)?)\s*%/);
      const asymPctMatch = textHint.match(
        /-\s*(\d+(?:\.\d+)?)\s*%\s*(?:\/|to|đến|~|-)\s*\+?\s*(\d+(?:\.\d+)?)\s*%/i
      );
      const textHintMatchesConverted = Boolean(
        (symPctMatch &&
          Math.abs(Number(symPctMatch[1]) - convLow) <= 2.5 &&
          Math.abs(Number(symPctMatch[1]) - lowerRangePct) > 4) ||
          (asymPctMatch &&
            Math.abs(Number(asymPctMatch[1]) - convLow) <= 2.5 &&
            Math.abs(Number(asymPctMatch[2]) - convHigh) <= 2.5 &&
            Math.abs(Number(asymPctMatch[1]) - lowerRangePct) > 4)
      );
      const hasFractionalBound =
        Math.abs(lowerRangePct - Math.round(lowerRangePct)) > 0.01 ||
        Math.abs(upperRangePct - Math.round(upperRangePct)) > 0.01;
      const arithmeticMidMatchesSpot =
        !formulaExplicitlyPct &&
        lowerRangePct > 15 &&
        spot > 15 &&
        hasFractionalBound &&
        Math.abs((lowerRangePct + upperRangePct) / 2 - spot) / spot <= 0.015;
      const geometricMidMatchesSpot =
        !formulaExplicitlyPct &&
        lowerRangePct > 15 &&
        spot > 15 &&
        hasFractionalBound &&
        Math.abs(Math.sqrt(lowerRangePct * upperRangePct) - spot) / spot <= 0.015;

      if (
        formulaExplicitlyPrice ||
        impossibleLowerPct ||
        (!formulaExplicitlyPct &&
          (textHintMatchesConverted ||
            arithmeticMidMatchesSpot ||
            geometricMidMatchesSpot))
      ) {
        lowerRangePct = Math.max(0.5, Math.round(convLow * 10) / 10);
        upperRangePct = Math.max(0.5, Math.round(convHigh * 10) / 10);
        rangePct = Math.round(((lowerRangePct + upperRangePct) / 2) * 10) / 10;
      }
    } else if (
      lowerRangePct >= 100 &&
      typeof rangePct === "number" &&
      Number.isFinite(rangePct) &&
      rangePct > 0 &&
      rangePct < 95
    ) {
      lowerRangePct = rangePct;
      upperRangePct = rangePct;
    }
  }

  return { rangePct, lowerRangePct, upperRangePct };
}

/**
 * Separates USD collateral notional from token-quantity collateral values so UI
 * NEVER renders a dollar sign on a token quantity (e.g. NEVER `~$100 jitoSOL`
 * when collateral is `100 jitoSOL` worth `~$6,027`).
 */
export function normalizeCollateralAmount(params: {
  rawCollateralVal?: number;
  collateralAmountFormula?: string;
  collateralSymbol: string;
  borrowAmountUsd: number;
  spotPriceUsd: number;
  upstreamStakeQty?: number;
  upstreamStakeUsd?: number;
  stepTokenQty?: number | null;
}): {
  collateralUsd: number | undefined;
  collateralTokenQty: number | null;
} {
  const raw = params.rawCollateralVal;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return { collateralUsd: undefined, collateralTokenQty: null };
  }
  const sym = cleanLpBaseSymbol(params.collateralSymbol, "SOL");
  if (isStableSymbol(sym)) {
    return { collateralUsd: raw, collateralTokenQty: null };
  }

  const formula = params.collateralAmountFormula ?? "";
  const formulaLooksTokenQty =
    Boolean(formula) &&
    !/usd|usdc|dollar|notional|value|capital|budget|price|\*/i.test(formula) &&
    /(?:qty|tokens?|units?|shares?|staked|collat(?:eral)?(?:Sol|Qty|Amount)?|\bsol\b|jitosol|msol|Sol$)/i.test(
      formula
    );
  const matchesUpstreamQty =
    typeof params.upstreamStakeQty === "number" &&
    params.upstreamStakeQty > 0 &&
    Math.abs(raw - params.upstreamStakeQty) / params.upstreamStakeQty <= 0.15 &&
    (params.spotPriceUsd > 2 ||
      (params.borrowAmountUsd > 0 && raw <= params.borrowAmountUsd));
  const matchesStepTokenQty =
    typeof params.stepTokenQty === "number" &&
    params.stepTokenQty > 0 &&
    Math.abs(raw - params.stepTokenQty) / params.stepTokenQty <= 0.15 &&
    (params.spotPriceUsd > 2 ||
      (params.borrowAmountUsd > 0 && raw <= params.borrowAmountUsd));
  const ltvImpossibleAsUsd =
    params.spotPriceUsd > 2 &&
    params.borrowAmountUsd > 0 &&
    raw < params.borrowAmountUsd &&
    raw * params.spotPriceUsd > params.borrowAmountUsd * 1.05;

  if (
    formulaLooksTokenQty ||
    matchesUpstreamQty ||
    matchesStepTokenQty ||
    ltvImpossibleAsUsd
  ) {
    const tokenQty = Math.round(raw * 10_000) / 10_000;
    let usdVal: number | undefined;
    if (
      matchesUpstreamQty &&
      typeof params.upstreamStakeUsd === "number" &&
      Number.isFinite(params.upstreamStakeUsd) &&
      params.upstreamStakeUsd > 0
    ) {
      usdVal = Math.round(params.upstreamStakeUsd * 100) / 100;
    } else if (
      Number.isFinite(params.spotPriceUsd) &&
      params.spotPriceUsd > 0
    ) {
      usdVal = Math.round(raw * params.spotPriceUsd * 100) / 100;
    }
    return { collateralUsd: usdVal, collateralTokenQty: tokenQty };
  }

  return { collateralUsd: raw, collateralTokenQty: null };
}

/**
 * Resolves the canonical LP pair symbols (e.g. `SOL` + `USDC`), preventing
 * degenerate `USDC/USDC` pairs when LLM-generated steps set both inputs to `USDC`.
 */
export function resolveLpDisplayPairSymbols(params: {
  inputSymbol?: string;
  secondaryInputSymbol?: string;
  outputSymbol?: string;
  fallbackBaseSymbol?: string;
  upstreamBaseSymbol?: string;
}): { primarySym: string; secondarySym: string } {
  const cleanPart = (raw?: string) =>
    (raw ?? "")
      .trim()
      .replace(/\s+(?:LP|DLMM|CLMM|WHIRLPOOL)$/i, "")
      .trim();

  const outRaw = cleanPart(params.outputSymbol);
  const slashParts = outRaw.includes("/")
    ? outRaw
        .split("/")
        .map((p) => cleanPart(p))
        .filter(Boolean)
    : [];

  const upBase = cleanPart(params.upstreamBaseSymbol);
  const inSym = cleanLpBaseSymbol(params.inputSymbol, "");
  const secSym = cleanLpBaseSymbol(params.secondaryInputSymbol, "");
  const fbBase = cleanLpBaseSymbol(params.fallbackBaseSymbol, "SOL");

  let primarySym = "";
  let secondarySym = "";

  if (
    slashParts.length >= 2 &&
    slashParts[0].toUpperCase() !== slashParts[1].toUpperCase()
  ) {
    primarySym =
      upBase && !isStableSymbol(upBase) && isStableSymbol(slashParts[0])
        ? upBase
        : slashParts[0];
    secondarySym = slashParts[1];
  } else {
    if (upBase && !isStableSymbol(upBase)) {
      primarySym = upBase;
    } else if (inSym && !isStableSymbol(inSym)) {
      primarySym = inSym;
    } else if (outRaw && !outRaw.includes("/") && !isStableSymbol(outRaw)) {
      primarySym = outRaw;
    } else if (fbBase && !isStableSymbol(fbBase)) {
      primarySym = fbBase;
    } else {
      primarySym = "SOL";
    }

    if (secSym && secSym.toUpperCase() !== primarySym.toUpperCase()) {
      secondarySym = secSym;
    } else if (
      inSym &&
      isStableSymbol(inSym) &&
      inSym.toUpperCase() !== primarySym.toUpperCase()
    ) {
      secondarySym = inSym;
    } else {
      secondarySym = primarySym.toUpperCase() === "USDC" ? "SOL" : "USDC";
    }
  }

  if (primarySym.toUpperCase() === secondarySym.toUpperCase()) {
    primarySym = !isStableSymbol(fbBase) ? fbBase : "SOL";
    secondarySym = primarySym.toUpperCase() === "USDC" ? "SOL" : "USDC";
  }

  return { primarySym, secondarySym };
}

/**
 * Replaces degenerate identical LP pair text (e.g. `Add USDC/USDC LP` or
 * `USDC + USDC`) with the resolved base/quote pair (e.g. `SOL/USDC` / `SOL + USDC`).
 */
export function sanitizeDuplicateLpPairText(
  text: string,
  primarySym: string,
  secondarySym: string
): string {
  if (!text || primarySym.toUpperCase() === secondarySym.toUpperCase()) {
    return text;
  }
  return text.replace(
    /\b([A-Za-z0-9]+)\s*([/+])\s*\1\b/gi,
    (_m, _dup: string, sep: string) =>
      sep === "+" ? `${primarySym} + ${secondarySym}` : `${primarySym}/${secondarySym}`
  );
}

const displayPool = z.object({
  baseMint: z.string().min(1),
  priceUsd: z.number().positive().finite(),
  reserveUsd: z.number().positive().finite(),
  suspiciousFlags: z.array(z.string()).max(0).optional(),
});

/** Stored strategy data is untyped. Only use it for indicative balance deltas. */
export function snapshotDisplayPrices(market?: { primaryPool?: unknown; pools?: unknown[] }) {
  const prices = new Map<string, { price: number; reserve: number }>();
  if (!market) return prices;
  for (const row of [market.primaryPool, ...(Array.isArray(market.pools) ? market.pools : [])]) {
    const parsed = displayPool.safeParse(row);
    if (!parsed.success) continue;
    const { baseMint, priceUsd, reserveUsd } = parsed.data;
    if (reserveUsd > (prices.get(baseMint)?.reserve ?? 0)) {
      prices.set(baseMint, { price: priceUsd, reserve: reserveUsd });
    }
  }
  return prices;
}

/** A missing spot cannot be inferred from another mint, even with the same ticker.
 * Zero means no conversion, never a valuation or a collateral sizing override. */
export function stepPriceUsd(
  mint: string, symbol: string, selected: SolanaPool, byMint: ReadonlyMap<string, SolanaPool>,
) {
  if (!mint) return 0;
  const ticker = symbol.trim().toUpperCase();
  if (mint === USDC_MINT || (isStableSymbol(ticker) && isStableMint(mint))) return 1;
  for (const pool of [selected, byMint.get(mint)]) {
    if (pool?.baseMint === mint && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0) return pool.priceUsd;
  }
  return 0;
}

/** Resolve the whole plan together so LP pairs and collateral can use upstream steps. */
export function resolvePipelineMetrics(
  config: Pick<ExecutionFlowConfig, "steps" | "baseSymbol">,
  linkedGenUiNode: WhiteboardNodeItem | null,
  resolvedPool: SolanaPool,
  bestPoolByMint: ReadonlyMap<string, SolanaPool>,
) {
  if (!config.steps.length) return [];
  const evaluated = linkedGenUiNode?.genUiApp
    ? evaluateGenUiApp(linkedGenUiNode.genUiApp, linkedGenUiNode.genUiValues, buildGenUiMarketContext(resolvedPool))
    : undefined;
  const rawEntries = config.steps.map((step) => ({
    step,
    live: resolveLiveStepMetrics(step, linkedGenUiNode, resolvedPool, evaluated),
  }));

  const byId = new Map(rawEntries.map((e) => [e.step.id, e]));

  return rawEntries.map((entry) => {
    const { step, live } = entry;
    let nextLive = live;

    const isLp =
      step.actionKind === "lp-deposit" || step.actionKind === "lp-withdraw";
    if (isLp) {
      const upstream = step.dependsOnStepId
        ? byId.get(step.dependsOnStepId)
        : undefined;
      const prepSwap = rawEntries.find(
        (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
      );
      const upstreamBase =
        upstream?.step.protocol === "jito" &&
        upstream.step.actionKind !== "unstake" &&
        !prepSwap
          ? upstream.step.outputSymbol
          : prepSwap?.step.outputSymbol;
      const { primarySym, secondarySym } = resolveLpDisplayPairSymbols({
        inputSymbol: step.inputSymbol,
        secondaryInputSymbol: step.secondaryInputSymbol,
        outputSymbol: step.outputSymbol,
        fallbackBaseSymbol: config.baseSymbol || resolvedPool.baseSymbol,
        upstreamBaseSymbol: upstreamBase,
      });
      const baseSpot = stepPriceUsd(
        step.outputMint !== USDC_MINT ? step.outputMint : step.inputMint,
        primarySym, resolvedPool, bestPoolByMint,
      );
      const normRange = normalizeLpRangePctBounds({
        rangePct: live.rangePct ?? step.rangePct,
        lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
        upperRangePct: live.upperRangePct ?? step.upperRangePct,
        lowerRangeFormula: step.lowerRangeFormula,
        upperRangeFormula: step.upperRangeFormula,
        spotPriceUsd: baseSpot,
        textHint: `${live.titleEn ?? step.titleEn} ${live.subtitleEn ?? step.subtitleEn} ${live.titleVi ?? step.titleVi} ${live.subtitleVi ?? step.subtitleVi}`,
      });
      const cleanTitleVi = sanitizeDuplicateLpPairText(
        live.titleVi ?? step.titleVi,
        primarySym,
        secondarySym
      );
      const cleanTitleEn = sanitizeDuplicateLpPairText(
        live.titleEn ?? step.titleEn,
        primarySym,
        secondarySym
      );
      const cleanSubVi = sanitizeDuplicateLpPairText(
        live.subtitleVi ?? step.subtitleVi,
        primarySym,
        secondarySym
      );
      const cleanSubEn = sanitizeDuplicateLpPairText(
        live.subtitleEn ?? step.subtitleEn,
        primarySym,
        secondarySym
      );
      nextLive = {
        ...nextLive,
        ...(normRange.rangePct !== undefined
          ? { rangePct: normRange.rangePct }
          : {}),
        ...(normRange.lowerRangePct !== undefined
          ? { lowerRangePct: normRange.lowerRangePct }
          : {}),
        ...(normRange.upperRangePct !== undefined
          ? { upperRangePct: normRange.upperRangePct }
          : {}),
        ...(cleanTitleVi !== step.titleVi ? { titleVi: cleanTitleVi } : {}),
        ...(cleanTitleEn !== step.titleEn ? { titleEn: cleanTitleEn } : {}),
        ...(cleanSubVi !== step.subtitleVi ? { subtitleVi: cleanSubVi } : {}),
        ...(cleanSubEn !== step.subtitleEn ? { subtitleEn: cleanSubEn } : {}),
      };
    }

    if (isKaminoBorrowAction(step) || isExternalManualExecutionStep(step)) {
      const rawCollat = live.collateralAmountUsd ?? step.collateralAmountUsd;
      if (rawCollat !== undefined && rawCollat > 0) {
        const upstream = step.dependsOnStepId
          ? byId.get(step.dependsOnStepId)
          : undefined;
        const collatSym =
          live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
        const collatSpot = stepPriceUsd(step.inputMint, collatSym, resolvedPool, bestPoolByMint);
        const normCollat = normalizeCollateralAmount({
          rawCollateralVal: rawCollat,
          collateralAmountFormula: step.collateralAmountFormula,
          collateralSymbol: collatSym,
          borrowAmountUsd: live.amountUsd,
          spotPriceUsd: collatSpot,
          upstreamStakeQty:
            upstream?.step.protocol === "jito"
              ? (upstream.live.tokenAmountUi ?? upstream.step.tokenAmountUi)
              : undefined,
          upstreamStakeUsd:
            upstream?.step.protocol === "jito"
              ? upstream.live.amountUsd
              : undefined,
          stepTokenQty: live.tokenAmountUi ?? step.tokenAmountUi ?? null,
        });
        if (normCollat.collateralTokenQty !== null) {
          nextLive = {
            ...nextLive,
            collateralAmountUsd: normCollat.collateralUsd ?? 0,
            ...(live.tokenAmountUi && live.tokenAmountUi > 0
              ? {}
              : {
                  tokenAmountUi: normCollat.collateralTokenQty,
                  tokenAmountUnit:
                    live.tokenAmountUnit ?? step.tokenAmountUnit ?? collatSym,
                }),
          };
        } else if (
          normCollat.collateralUsd !== undefined &&
          normCollat.collateralUsd !== live.collateralAmountUsd
        ) {
          nextLive = {
            ...nextLive,
            collateralAmountUsd: normCollat.collateralUsd,
          };
        }
      }
    }

    return { step, live: nextLive };
  });
}
