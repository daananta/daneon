import fc from "fast-check";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type {
  BorrowLeg,
  ClmmLpLeg,
  ConditionalTriggerLeg,
  DcaLeg,
  ReserveLeg,
  SpotLeg,
  StakeLeg,
  StrategyIR,
  StrategyIRInput,
  StrategyLeg,
  SupplyLeg,
} from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

export const PAXG_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
export const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
export const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const JITOSOL_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";

export const ASSET_PRICES_USD: Readonly<Record<string, number>> = {
  SOL: 142.5,
  PAXG: 3_120,
  WIF: 0.68,
  JUP: 0.95,
  JITOSOL: 158.2,
  USDC: 1,
  USDT: 1,
};

function makePool(
  symbol: string,
  mint: string,
  priceUsd: number,
  dexId: "orca" | "raydium" | "meteora" = "orca",
  baseApr = 42,
): SolanaPool {
  const dexName = dexId === "raydium" ? "Raydium" : dexId === "meteora" ? "Meteora" : "Orca";
  return {
    address: `Pool_${symbol}_${dexId}_111111111111111111111111111`.slice(0, 44),
    name: `${symbol} / USDC`,
    observation: { source: "coingecko-pro", observedAt: Date.now() },
    baseSymbol: symbol,
    quoteSymbol: "USDC",
    baseMint: mint,
    quoteMint: USDC_MINT,
    dexId,
    dexName,
    priceUsd,
    priceChange24h: 1.2,
    volume24hUsd: 45_000_000,
    reserveUsd: 18_000_000,
    buys24h: 12_000,
    sells24h: 11_000,
    feeTierBps: 25,
    estimatedBaseApr: baseApr,
    fdvUsd: 20_000_000_000,
    poolCreatedAt: "2024-01-01T00:00:00Z",
    healthScore: 94,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
    jupiterSwapUrl: `https://jup.ag/swap/USDC-${symbol}`,
  };
}

export const SOL_POOL = makePool("SOL", SOL_MINT, 142.5, "orca", 45);
export const SOL_RAYDIUM_POOL = makePool("SOL", SOL_MINT, 142.5, "raydium", 48);
export const PAXG_POOL = makePool("PAXG", PAXG_MINT, 3_120, "orca", 12);
export const WIF_POOL = makePool("WIF", WIF_MINT, 0.68, "meteora", 68);
export const JUP_POOL = makePool("JUP", JUP_MINT, 0.95, "orca", 38);
export const JITOSOL_POOL = makePool("jitoSOL", JITOSOL_MINT, 158.2, "orca", 14);

export function makeEvidence(): GatheredEvidence {
  const verifiedSol: SolanaPool = {
    ...SOL_POOL,
    clmmObservation: {
      source: "solana-rpc",
      venue: "orca",
      address: SOL_POOL.address,
      baseMint: SOL_POOL.baseMint,
      quoteMint: SOL_POOL.quoteMint,
      slot: 300_000_000,
      observedAt: SOL_POOL.observation?.observedAt ?? Date.now(),
    },
  };
  return {
    pools: [verifiedSol, SOL_RAYDIUM_POOL, PAXG_POOL, WIF_POOL, JUP_POOL, JITOSOL_POOL],
    primaryPool: verifiedSol,
    poolsByMint: {
      [SOL_MINT]: verifiedSol,
      [PAXG_MINT]: PAXG_POOL,
      [WIF_MINT]: WIF_POOL,
      [JUP_MINT]: JUP_POOL,
      [JITOSOL_MINT]: JITOSOL_POOL,
    },
    risk: null,
    jupiter: null,
    volatility: null,
  };
}

export const arbLocale = fc.constantFrom<"en" | "vi">("en", "vi");
export const arbDex = fc.constantFrom<"orca" | "raydium" | "meteora">("orca", "raydium", "meteora");
export const arbLendingProto = fc.constantFrom<"kamino" | "marginfi" | "drift">("kamino", "marginfi", "drift");
export const arbStakeProto = fc.constantFrom<"jito" | "marinade" | "blazestake">("jito", "marinade", "blazestake");
export const arbStable = fc.constantFrom("USDC", "USDT");
export const arbVolatileAsset = fc.constantFrom("SOL", "PAXG", "WIF", "JUP");
export const arbAnyAsset = fc.constantFrom("SOL", "USDC", "USDT", "PAXG", "WIF", "JUP", "jitoSOL");
export const arbHorizonDays = fc.integer({ min: 1, max: 365 });

export const arbShockRange = fc
  .tuple(fc.integer({ min: -85, max: -10 }), fc.integer({ min: 10, max: 250 }))
  .map(([minPct, maxPct]) => ({ minPct, maxPct }));

export const arbCapital = fc.oneof(
  fc.record({
    amount: fc.integer({ min: 100, max: 500_000 }),
    denomination: fc.constant<"usd">("usd"),
    symbol: arbStable,
  }),
  fc.record({
    amount: fc.double({ min: 0.5, max: 5_000, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
    denomination: fc.constant<"token">("token"),
    symbol: fc.constantFrom("SOL", "PAXG", "WIF", "JUP", "jitoSOL", "USDC"),
  }),
);

export function arbWalletFunding(weight?: number) {
  return fc.record({
    source: fc.constant<"wallet">("wallet"),
    weightPct: weight !== undefined ? fc.constant(weight) : fc.integer({ min: 5, max: 100 }),
  });
}

export function arbSpotLeg(id: string, funding: fc.Arbitrary<SpotLeg["funding"]>): fc.Arbitrary<SpotLeg> {
  return fc.record(
    {
      id: fc.constant(id),
      kind: fc.constant<"spot">("spot"),
      asset: arbAnyAsset,
      funding,
      stopLossPct: fc.option(fc.integer({ min: 5, max: 50 }), { nil: undefined }),
      takeProfitPct: fc.option(fc.integer({ min: 10, max: 200 }), { nil: undefined }),
    },
    { requiredKeys: ["id", "kind", "asset", "funding"] },
  );
}

export function arbStakeLeg(id: string, funding: fc.Arbitrary<StakeLeg["funding"]>): fc.Arbitrary<StakeLeg> {
  return fc
    .tuple(
      arbStakeProto,
      fc.option(fc.double({ min: 0, max: 35, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(1))), { nil: undefined }),
      funding,
    )
    .map(([protocol, apyPct, f]) => ({
      id,
      kind: "stake",
      protocol,
      inputAsset: "SOL",
      outputAsset: protocol === "jito" ? "jitoSOL" : protocol === "marinade" ? "mSOL" : "bSOL",
      ...(apyPct !== undefined ? { apyPct } : {}),
      funding: f,
    }));
}

export function arbSupplyLeg(id: string, funding: fc.Arbitrary<SupplyLeg["funding"]>): fc.Arbitrary<SupplyLeg> {
  return fc
    .tuple(
      arbLendingProto,
      arbAnyAsset,
      fc.option(fc.double({ min: 0, max: 60, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(1))), { nil: undefined }),
      funding,
    )
    .map(([protocol, asset, aprPct, f]) => ({
      id,
      kind: "supply",
      protocol,
      asset,
      ...(aprPct !== undefined ? { aprPct } : {}),
      funding: f,
    }));
}

export function arbClmmLpLeg(id: string, funding: fc.Arbitrary<ClmmLpLeg["funding"]>): fc.Arbitrary<ClmmLpLeg> {
  return fc
    .tuple(
      arbDex,
      arbVolatileAsset,
      fc.constantFrom("USDC", "USDT", "SOL"),
      fc.integer({ min: 2, max: 85 }),
      fc.integer({ min: 2, max: 200 }),
      fc.boolean(),
      fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
      fc.option(fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(1))), { nil: undefined }),
      funding,
    )
    .map(([dex, baseAsset, rawQuote, lo, hi, symmetric, swapRatioToBasePct, poolAprPct, f]) => {
      const quoteAsset = rawQuote.toUpperCase() === baseAsset.toUpperCase() ? "USDC" : rawQuote;
      return {
        id,
        kind: "clmm-lp",
        dex,
        baseAsset,
        quoteAsset,
        lowerPct: lo,
        upperPct: symmetric ? lo : hi,
        ...(swapRatioToBasePct !== undefined ? { swapRatioToBasePct } : {}),
        ...(poolAprPct !== undefined ? { poolAprPct } : {}),
        funding: f,
      };
    });
}

export function arbDcaLeg(id: string, funding: fc.Arbitrary<DcaLeg["funding"]>): fc.Arbitrary<DcaLeg> {
  return fc
    .tuple(
      arbVolatileAsset,
      fc.array(
        fc.record({
          weightPct: fc.integer({ min: 10, max: 100 }),
          triggerDropPct: fc.constantFrom(0, -5, -10, -15, -20, -30, -40),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      fc.option(fc.integer({ min: 10, max: 200 }), { nil: undefined }),
      fc.option(fc.integer({ min: 5, max: 60 }), { nil: undefined }),
      funding,
    )
    .map(([asset, tranches, takeProfitPct, stopLossPct, f]) => ({
      id,
      kind: "dca",
      asset,
      tranches,
      ...(takeProfitPct !== undefined ? { takeProfitPct } : {}),
      ...(stopLossPct !== undefined ? { stopLossPct } : {}),
      funding: f,
    }));
}

export function arbReserveLeg(id: string, funding: fc.Arbitrary<ReserveLeg["funding"]>): fc.Arbitrary<ReserveLeg> {
  return fc.tuple(fc.constantFrom<"USDC" | "USDT">("USDC", "USDT"), funding).map(([asset, f]) => ({
    id,
    kind: "reserve",
    asset,
    funding: f,
  }));
}

export function arbFundedLeg(
  id: string,
  funding: fc.Arbitrary<SpotLeg["funding"]>,
): fc.Arbitrary<Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg>> {
  return fc.oneof(
    arbSpotLeg(id, funding),
    arbStakeLeg(id, funding),
    arbSupplyLeg(id, funding),
    arbClmmLpLeg(id, funding),
    arbDcaLeg(id, funding),
    arbReserveLeg(id, funding),
  );
}

export function arbCollateralLeg(
  id: string,
  funding: fc.Arbitrary<SpotLeg["funding"]>,
): fc.Arbitrary<SpotLeg | StakeLeg | SupplyLeg | ReserveLeg> {
  return fc.oneof(
    arbSpotLeg(id, funding),
    arbStakeLeg(id, funding),
    arbSupplyLeg(id, funding),
    arbReserveLeg(id, funding),
  );
}

export function arbBorrowForCollateral(
  id: string,
  collateralLegId: string,
  loopRange: { min: number; max: number },
): fc.Arbitrary<BorrowLeg> {
  return fc
    .tuple(
      arbLendingProto,
      fc.constantFrom("USDC", "USDT", "SOL", "WIF"),
      fc.integer({ min: 10, max: 90 }),
      fc.integer({ min: 5, max: 75 }),
      fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(1))),
      fc.integer(loopRange),
    )
    .map(([protocol, borrowAsset, liquidationThresholdPct, rawLtv, borrowAprPct, loopIterations]) => ({
      id,
      kind: "borrow",
      protocol,
      collateralLegId,
      borrowAsset,
      ltvPct: Math.max(1, Math.min(rawLtv, liquidationThresholdPct > 10 ? liquidationThresholdPct - 5 : liquidationThresholdPct - 1)),
      borrowAprPct,
      liquidationThresholdPct,
      loopIterations,
    }));
}

export const arbSingleBranchIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(arbLocale, arbCapital, arbHorizonDays, arbShockRange, arbFundedLeg("leg_1", arbWalletFunding(100)))
  .map(([locale, capital, horizonDays, shockRange, leg]) => ({
    mode: "strategy",
    locale,
    capital,
    horizonDays,
    shockRange,
    leverageAllowed: false,
    legs: [leg],
  }));

export const arbMultiBranchYIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    fc.integer({ min: 2, max: 4 }).chain((n) =>
      fc.tuple(...Array.from({ length: n }, (_, i) => arbFundedLeg(`w_${i + 1}`, arbWalletFunding()))),
    ),
  )
  .map(([locale, capital, horizonDays, shockRange, legs]) => ({
    mode: "strategy",
    locale,
    capital,
    horizonDays,
    shockRange,
    leverageAllowed: false,
    legs,
  }));

export const arbBorrowChainIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbCollateralLeg("col_1", arbWalletFunding()),
    fc.option(
      fc.oneof(
        arbReserveLeg("res_1", arbWalletFunding()),
        arbSupplyLeg("sup_1", arbWalletFunding()),
        arbSpotLeg("spt_1", arbWalletFunding()),
      ),
      { nil: undefined },
    ),
    arbBorrowForCollateral("bor_1", "col_1", { min: 1, max: 1 }),
    fc.integer({ min: 0, max: 2 }),
    fc.integer({ min: 20, max: 100 }),
    fc.integer({ min: 10, max: 50 }),
    fc.boolean(),
    fc.integer({ min: -95, max: -5 }),
  )
  .chain(
    ([
      locale,
      capital,
      horizonDays,
      shockRange,
      colLeg,
      siblingLeg,
      borLeg,
      dsCount,
      share1,
      share2Raw,
      withRepay,
      trigPct,
    ]) => {
      const s1 = dsCount === 2 ? Math.min(share1, 70) : share1;
      const s2 = Math.min(share2Raw, 100 - s1);
      const dsArbs: Array<fc.Arbitrary<Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg>>> = [];
      if (dsCount >= 1) {
        dsArbs.push(arbFundedLeg("ds_1", fc.constant({ source: "leg", legId: "bor_1", sharePct: s1 })));
      }
      if (dsCount >= 2 && s2 > 0) {
        dsArbs.push(arbFundedLeg("ds_2", fc.constant({ source: "leg", legId: "bor_1", sharePct: s2 })));
      }
      const dsTuple = dsArbs.length > 0 ? fc.tuple(...dsArbs) : fc.constant([]);
      return dsTuple.map((dsLegs) => {
        const legs: StrategyLeg[] = [colLeg];
        if (siblingLeg) legs.push(siblingLeg);
        legs.push(borLeg, ...dsLegs);
        if (withRepay && siblingLeg) {
          legs.push({
            id: "trig_repay_1",
            kind: "conditional-trigger",
            watchAsset: "SOL",
            triggerPct: trigPct,
            direction: "drop",
            action: "repay",
            sourceLegId: siblingLeg.id,
            targetLegId: borLeg.id,
          });
        }
        return {
          mode: "strategy" as const,
          locale,
          capital,
          horizonDays,
          shockRange,
          leverageAllowed: true,
          legs,
        };
      });
    },
  );

export const arbLoopIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbCollateralLeg("col_loop", arbWalletFunding()),
    fc.option(
      fc.oneof(
        arbReserveLeg("res_loop", arbWalletFunding()),
        arbSupplyLeg("sup_loop", arbWalletFunding()),
        arbSpotLeg("spt_loop", arbWalletFunding()),
      ),
      { nil: undefined },
    ),
    arbBorrowForCollateral("bor_loop", "col_loop", { min: 2, max: 5 }),
    fc.boolean(),
    fc.integer({ min: -95, max: -5 }),
  )
  .map(([locale, capital, horizonDays, shockRange, colLeg, siblingLeg, borLeg, withRepay, trigPct]) => {
    const legs: StrategyLeg[] = [colLeg];
    if (siblingLeg) legs.push(siblingLeg);
    legs.push(borLeg);
    if (withRepay && siblingLeg) {
      legs.push({
        id: "trig_loop_repay",
        kind: "conditional-trigger",
        watchAsset: "SOL",
        triggerPct: trigPct,
        direction: "drop",
        action: "repay",
        sourceLegId: siblingLeg.id,
        targetLegId: borLeg.id,
      });
    }
    return {
      mode: "strategy",
      locale,
      capital,
      horizonDays,
      shockRange,
      leverageAllowed: true,
      legs,
    };
  });

export const arbMultiRepayIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbCollateralLeg("col_a", arbWalletFunding()),
    arbCollateralLeg("col_b", arbWalletFunding()),
    fc.oneof(
      arbReserveLeg("repay_src", arbWalletFunding()),
      arbSupplyLeg("repay_src", arbWalletFunding()),
      arbSpotLeg("repay_src", arbWalletFunding()),
    ),
    arbBorrowForCollateral("bor_a", "col_a", { min: 1, max: 3 }),
    arbBorrowForCollateral("bor_b", "col_b", { min: 1, max: 3 }),
    fc.integer({ min: -95, max: -5 }),
    fc.integer({ min: -95, max: -5 }),
  )
  .map(
    ([locale, capital, horizonDays, shockRange, colA, colB, repaySrc, borA, borB, trigA, trigB]) => ({
      mode: "strategy",
      locale,
      capital,
      horizonDays,
      shockRange,
      leverageAllowed: true,
      legs: [
        colA,
        colB,
        repaySrc,
        borA,
        borB,
        {
          id: "trig_a",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: trigA,
          direction: "drop",
          action: "repay",
          sourceLegId: repaySrc.id,
          targetLegId: borA.id,
        },
        {
          id: "trig_b",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: trigB,
          direction: "drop",
          action: "repay",
          sourceLegId: repaySrc.id,
          targetLegId: borB.id,
        },
      ],
    }),
  );

export const arbDerivedNonBorrowChainIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbFundedLeg("parent_1", arbWalletFunding(100)),
    fc.integer({ min: 10, max: 100 }),
  )
  .chain(([locale, capital, horizonDays, shockRange, parentLeg, sharePct]) =>
    arbFundedLeg("child_1", fc.constant({ source: "leg", legId: "parent_1", sharePct })).map(
      (childLeg) => ({
        mode: "strategy" as const,
        locale,
        capital,
        horizonDays,
        shockRange,
        leverageAllowed: false,
        legs: [parentLeg, childLeg],
      }),
    ),
  );

export const arbHeavyCompactionIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbClmmLpLeg("lp_a", arbWalletFunding()),
    arbClmmLpLeg("lp_b", arbWalletFunding()),
    arbStakeLeg("stk_a", arbWalletFunding()),
    arbReserveLeg("res_a", arbWalletFunding()),
    arbBorrowForCollateral("bor_h", "stk_a", { min: 1, max: 3 }),
    arbDcaLeg("dca_a", arbWalletFunding()),
    fc.integer({ min: -85, max: -10 }),
  )
  .map(([locale, capital, horizonDays, shockRange, lpA, lpB, stkA, resA, borH, dcaA, trigPct]) => ({
    mode: "strategy",
    locale,
    capital,
    horizonDays,
    shockRange,
    leverageAllowed: true,
    legs: [
      lpA,
      lpB,
      stkA,
      resA,
      dcaA,
      borH,
      {
        id: "trig_h",
        kind: "conditional-trigger",
        watchAsset: "SOL",
        triggerPct: trigPct,
        direction: "drop",
        action: "repay",
        sourceLegId: resA.id,
        targetLegId: borH.id,
      },
    ],
  }));

// Non-repay conditional triggers (TP / SL / buy-dip) attached to LP / Supply / Spot / Reserve / Stake
export const arbNonRepayTriggersIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbFundedLeg("src_1", arbWalletFunding(100)),
    fc.constantFrom<"take-profit" | "stop-loss" | "buy-dip">("take-profit", "stop-loss", "buy-dip"),
    fc.integer({ min: 10, max: 80 }),
  )
  .map(([locale, capital, horizonDays, shockRange, srcLeg, action, mag]) => {
    const direction = action === "take-profit" ? ("rise" as const) : ("drop" as const);
    return {
      mode: "strategy",
      locale,
      capital,
      horizonDays,
      shockRange,
      leverageAllowed: false,
      legs: [
        srcLeg,
        {
          id: "trig_act",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: direction === "drop" ? -mag : mag,
          direction,
          action,
          sourceLegId: srcLeg.id,
        },
      ],
    };
  });

export const arbTokenAuditIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(arbLocale, arbCapital, arbHorizonDays, arbShockRange, arbVolatileAsset)
  .map(([locale, capital, horizonDays, shockRange, asset]) => ({
    mode: "token-audit",
    locale,
    capital,
    horizonDays,
    shockRange,
    leverageAllowed: false,
    legs: [
      {
        id: "audit_spot",
        kind: "spot",
        asset,
        stopLossPct: 15,
        takeProfitPct: 40,
        funding: { source: "wallet", weightPct: 100 },
      },
    ],
  }));

// Multi-hop derived chain (3-4 hops: wallet -> hop1 -> hop2 -> hop3 + sibling wallet branch)
export const arbMultiHopDerivedChainIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbShockRange,
    arbFundedLeg("mh_w1", arbWalletFunding()),
    arbFundedLeg("mh_w2", arbWalletFunding()),
    fc.integer({ min: 20, max: 100 }),
    fc.integer({ min: 20, max: 100 }),
  )
  .chain(([locale, capital, horizonDays, shockRange, w1, w2, s1, s2]) =>
    fc
      .tuple(
        arbFundedLeg("mh_h2", fc.constant({ source: "leg" as const, legId: "mh_w1", sharePct: s1 })),
        arbFundedLeg("mh_h3", fc.constant({ source: "leg" as const, legId: "mh_h2", sharePct: s2 })),
      )
      .map(([h2, h3]) => ({
        mode: "strategy" as const,
        locale,
        capital,
        horizonDays,
        shockRange,
        leverageAllowed: false,
        legs: [w1, w2, h2, h3],
      })),
  );

// Derived repay source (source: "leg" from wallet ancestor, sibling borrow, or own borrow) + optional wallet-repay with derived child
export const arbDerivedRepayIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbCollateralLeg("dcol_1", arbWalletFunding()),
    arbFundedLeg("dpar_1", arbWalletFunding()),
    arbBorrowForCollateral("dbor_1", "dcol_1", { min: 1, max: 1 }),
    fc.constantFrom<"wallet-parent" | "own-borrow" | "repay-with-child">("wallet-parent", "own-borrow", "repay-with-child"),
    fc.integer({ min: 25, max: 100 }),
    fc.integer({ min: -85, max: -10 }),
    fc.constantFrom<"reserve" | "supply" | "spot">("reserve", "supply", "spot"),
  )
  .chain(([locale, capital, horizonDays, col1, par1, bor1, variant, sharePct, trigPct, srcKind]) => {
    const funding: SpotLeg["funding"] =
      variant === "wallet-parent"
        ? { source: "leg", legId: par1.id, sharePct }
        : variant === "own-borrow"
          ? { source: "leg", legId: bor1.id, sharePct }
          : { source: "wallet", weightPct: 50 };
    const srcArb =
      srcKind === "reserve"
        ? arbReserveLeg("drep_src", fc.constant(funding))
        : srcKind === "supply"
          ? arbSupplyLeg("drep_src", fc.constant(funding))
          : arbSpotLeg("drep_src", fc.constant(funding));
    return fc
      .tuple(srcArb, arbSpotLeg("drep_child", fc.constant({ source: "leg" as const, legId: "drep_src", sharePct: Math.min(sharePct, 75) })))
      .map(([repSrc, repChild]): StrategyIRInput => {
        const legs: StrategyLeg[] =
          variant === "wallet-parent"
            ? [col1, bor1, par1, repSrc]
            : variant === "own-borrow"
              ? [col1, bor1, repSrc]
              : [col1, bor1, repSrc, repChild];
        legs.push({
          id: "dtrig_1",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: trigPct,
          direction: "drop",
          action: "repay",
          sourceLegId: repSrc.id,
          targetLegId: bor1.id,
        });
        return {
          mode: "strategy",
          locale,
          capital,
          horizonDays,
          shockRange: { minPct: -90, maxPct: 80 },
          leverageAllowed: true,
          legs,
        };
      });
  });

// Long valid leg IDs (28-36 chars) & 10-leg compaction / non-frozen shockPct stress IR
export const arbLongIdStressIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    arbCapital,
    arbHorizonDays,
    arbCollateralLeg("kamino_sol_collateral_position_alpha", arbWalletFunding()),
    arbReserveLeg("usdc_standby_repay_buffer_position_01", arbWalletFunding()),
    arbBorrowForCollateral("kamino_usdc_borrow_position_beta_001", "kamino_sol_collateral_position_alpha", { min: 1, max: 3 }),
    arbClmmLpLeg("orca_whirlpool_clmm_position_gamma_01", arbWalletFunding()),
    arbDcaLeg("jupiter_dca_accumulation_tranche_001", arbWalletFunding()),
    fc.integer({ min: -80, max: -10 }),
  )
  .map(([locale, capital, horizonDays, col, res, bor, lp, dca, trigPct]) => ({
    mode: "strategy",
    locale,
    capital,
    horizonDays,
    shockRange: { minPct: -85, maxPct: 120 },
    leverageAllowed: true,
    legs: [
      col,
      res,
      lp,
      dca,
      bor,
      {
        id: "conditional_repay_trigger_delta_0001",
        kind: "conditional-trigger",
        watchAsset: "SOL",
        triggerPct: trigPct,
        direction: "drop",
        action: "repay",
        sourceLegId: res.id,
        targetLegId: bor.id,
      },
    ],
  }));

export const arbLossBudgetIR: fc.Arbitrary<StrategyIRInput> = fc
  .tuple(
    arbLocale,
    fc.oneof(
      fc.record({ amount: fc.integer({ min: 500, max: 500_000 }), denomination: fc.constant<"usd">("usd"), symbol: fc.constant("USDC") }),
      fc.record({
        amount: fc.double({ min: 5, max: 5_000, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
        denomination: fc.constant<"token">("token"),
        symbol: fc.constantFrom("SOL", "PAXG", "WIF", "JUP", "jitoSOL"),
      }),
    ),
    fc.integer({ min: 10, max: 100_000 }),
    fc.integer({ min: -95, max: -5 }),
    fc.integer({ min: 7, max: 180 }),
  )
  .map(([locale, capital, maxLossRaw, crashShockPct, horizonDays]) => {
    const unitPx = ASSET_PRICES_USD[capital.symbol.toUpperCase()] ?? 1;
    const approxCap = capital.denomination === "usd" ? capital.amount : capital.amount * unitPx;
    const maxLossUsd = Math.min(maxLossRaw, Math.max(10, Math.floor(Math.max(500, approxCap) * 0.45)));
    return {
      mode: "strategy",
      locale,
      capital,
      horizonDays,
      maxLossUsd,
      crashShockPct,
      leverageAllowed: false,
      legs: [],
    };
  });

export const arbAnyValidStrategyIR: fc.Arbitrary<StrategyIRInput> = fc.oneof(
  { weight: 2, arbitrary: arbSingleBranchIR },
  { weight: 3, arbitrary: arbMultiBranchYIR },
  { weight: 3, arbitrary: arbBorrowChainIR },
  { weight: 2, arbitrary: arbLoopIR },
  { weight: 2, arbitrary: arbMultiRepayIR },
  { weight: 2, arbitrary: arbDerivedNonBorrowChainIR },
  { weight: 2, arbitrary: arbMultiHopDerivedChainIR },
  { weight: 2, arbitrary: arbDerivedRepayIR },
  { weight: 2, arbitrary: arbLongIdStressIR },
  { weight: 1, arbitrary: arbHeavyCompactionIR },
  { weight: 2, arbitrary: arbNonRepayTriggersIR },
  { weight: 1, arbitrary: arbTokenAuditIR },
);

export function zeroRatesInIR(ir: StrategyIR): StrategyIR {
  return {
    ...ir,
    legs: ir.legs.map((leg) => {
      if (leg.kind === "stake") return { ...leg, apyPct: 0 };
      if (leg.kind === "supply") return { ...leg, aprPct: 0 };
      if (leg.kind === "borrow") return { ...leg, borrowAprPct: 0 };
      if (leg.kind === "clmm-lp") return { ...leg, poolAprPct: 0 };
      return leg;
    }),
  };
}

export function zeroRateAndShockInputs(spec: GenUiAppSpec): Record<string, number> {
  const vals: Record<string, number> = {};
  for (const inp of spec.inputs) {
    const k = inp.key;
    if (
      k === "shockPct" ||
      k === "slippagePct" ||
      k === "stakeApyPct" ||
      k === "supplyAprPct" ||
      k === "borrowAprPct" ||
      k === "baseAprPct" ||
      k.endsWith("_apyPct") ||
      k.endsWith("_aprPct") ||
      k.endsWith("_borrowAprPct")
    ) {
      vals[k] = 0;
    } else {
      vals[k] = inp.defaultValue;
    }
  }
  return vals;
}

export function defaultInputs(spec: GenUiAppSpec): Record<string, number> {
  const vals: Record<string, number> = {};
  for (const inp of spec.inputs) {
    vals[inp.key] = inp.defaultValue;
  }
  return vals;
}

export function hasCycleInDirectedEdges(
  nodeIds: Set<string>,
  edges: Array<{ from: string; to: string }>,
): boolean {
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const color = new Map<string, 0 | 1 | 2>();
  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) return true;
      if (c === 0 && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const id of adj.keys()) {
    if ((color.get(id) ?? 0) === 0 && dfs(id)) return true;
  }
  return false;
}
