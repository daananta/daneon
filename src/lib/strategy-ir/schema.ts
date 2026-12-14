import { z } from "zod";

const LegIdSchema = z.string().trim().min(1).max(40);
const SymbolSchema = z.string().trim().min(1).max(20);

export const WalletFundingSchema = z
  .object({
    source: z.literal("wallet"),
    weightPct: z.number().finite().min(0).max(100),
  })
  .strict();

export const DerivedLegFundingSchema = z
  .object({
    source: z.literal("leg"),
    legId: LegIdSchema,
    sharePct: z.number().finite().gt(0).max(100),
  })
  .strict();

export const LegFundingSchema = z.discriminatedUnion("source", [
  WalletFundingSchema,
  DerivedLegFundingSchema,
]);

export type WalletFunding = z.infer<typeof WalletFundingSchema>;
export type DerivedLegFunding = z.infer<typeof DerivedLegFundingSchema>;
export type LegFunding = z.infer<typeof LegFundingSchema>;

export const SpotLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("spot"),
    asset: SymbolSchema,
    funding: LegFundingSchema,
    weightPct: z.number().finite().min(0).max(100).optional(),
    stopLossPct: z
      .number()
      .finite()
      .refine((n) => Math.abs(n) >= 1 && Math.abs(n) <= 95, {
        message: "stopLossPct magnitude must be between 1 and 95",
      })
      .optional(),
    takeProfitPct: z.number().finite().min(1).max(1000).optional(),
  })
  .strict();

export const StakeLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("stake"),
    protocol: z.enum(["jito", "marinade", "blazestake"]),
    inputAsset: z.literal("SOL"),
    outputAsset: SymbolSchema,
    apyPct: z.number().finite().min(0).max(50).optional(),
    funding: LegFundingSchema,
  })
  .strict();

export const SupplyLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("supply"),
    protocol: z.enum(["kamino", "marginfi", "drift"]),
    asset: SymbolSchema,
    aprPct: z.number().finite().min(0).max(100).optional(),
    funding: LegFundingSchema,
  })
  .strict();

export const BorrowLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("borrow"),
    protocol: z.enum(["kamino", "marginfi", "drift"]),
    collateralLegId: LegIdSchema,
    borrowAsset: SymbolSchema,
    ltvPct: z.number().finite().gt(0).max(95),
    borrowAprPct: z.number().finite().min(0).max(100).optional(),
    liquidationThresholdPct: z.number().finite().gt(0).max(98).optional(),
    loopIterations: z.number().int().min(1).max(10).optional(),
  })
  .strict();

export const ClmmLpLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("clmm-lp"),
    dex: z.enum(["orca", "raydium", "meteora", "model"]),
    baseAsset: SymbolSchema,
    quoteAsset: SymbolSchema,
    lowerPct: z
      .number()
      .finite()
      .refine((n) => Math.abs(n) > 0 && Math.abs(n) <= 95, {
        message: "lowerPct magnitude must be in (0, 95]",
      }),
    upperPct: z.number().finite().gt(0).max(500),
    swapRatioToBasePct: z.number().finite().min(0).max(100).optional(),
    poolAprPct: z.number().finite().min(0).max(500).optional(),
    funding: LegFundingSchema,
  })
  .strict();

export const DcaTrancheSchema = z
  .object({
    weightPct: z.number().finite().gt(0).max(100),
    triggerDropPct: z.number().finite().min(-90).max(90),
  })
  .strict();

export const DcaLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("dca"),
    asset: SymbolSchema,
    tranches: z.array(DcaTrancheSchema).min(1).max(6),
    takeProfitPct: z.number().finite().min(1).max(1000).optional(),
    stopLossPct: z
      .number()
      .finite()
      .refine((n) => Math.abs(n) >= 1 && Math.abs(n) <= 95, {
        message: "stopLossPct magnitude must be between 1 and 95",
      })
      .optional(),
    funding: LegFundingSchema,
  })
  .strict();

export const ReserveLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("reserve"),
    asset: z.enum(["USDC", "USDT"]),
    funding: LegFundingSchema,
  })
  .strict();

export const ConditionalTriggerLegSchema = z
  .object({
    id: LegIdSchema,
    kind: z.literal("conditional-trigger"),
    watchAsset: SymbolSchema,
    triggerPct: z.number().finite().min(-95).max(1000),
    direction: z.enum(["drop", "rise"]),
    action: z.enum(["repay", "take-profit", "stop-loss", "buy-dip"]),
    sourceLegId: LegIdSchema,
    targetLegId: LegIdSchema.optional(),
  })
  .strict();

export const StrategyLegSchema = z.discriminatedUnion("kind", [
  SpotLegSchema,
  StakeLegSchema,
  SupplyLegSchema,
  BorrowLegSchema,
  ClmmLpLegSchema,
  DcaLegSchema,
  ReserveLegSchema,
  ConditionalTriggerLegSchema,
]);

export type SpotLeg = z.infer<typeof SpotLegSchema>;
export type StakeLeg = z.infer<typeof StakeLegSchema>;
export type SupplyLeg = z.infer<typeof SupplyLegSchema>;
export type BorrowLeg = z.infer<typeof BorrowLegSchema>;
export type ClmmLpLeg = z.infer<typeof ClmmLpLegSchema>;
export type DcaTranche = z.infer<typeof DcaTrancheSchema>;
export type DcaLeg = z.infer<typeof DcaLegSchema>;
export type ReserveLeg = z.infer<typeof ReserveLegSchema>;
export type ConditionalTriggerLeg = z.infer<typeof ConditionalTriggerLegSchema>;
export type StrategyLeg = z.infer<typeof StrategyLegSchema>;

export const StrategyModeSchema = z.enum([
  "strategy",
  "token-audit",
  "wallet-audit",
  "compare",
  "whale",
  "out-of-scope",
]);
export type StrategyMode = z.infer<typeof StrategyModeSchema>;

export const StrategyCapitalSchema = z
  .object({
    amount: z.number().finite().min(0).max(1_000_000_000),
    denomination: z.enum(["usd", "token"]),
    symbol: SymbolSchema,
  })
  .strict();
export type StrategyCapital = z.infer<typeof StrategyCapitalSchema>;

export const ShockRangeSchema = z
  .object({
    minPct: z.number().finite().min(-95).max(-1),
    maxPct: z.number().finite().min(1).max(500),
  })
  .strict();
export type ShockRange = z.infer<typeof ShockRangeSchema>;

export const StrategyIRSchema = z
  .object({
    mode: StrategyModeSchema,
    locale: z.enum(["en", "vi"]),
    title: z.string().trim().min(1).max(100).optional(),
    capital: StrategyCapitalSchema.default({
      amount: 0,
      denomination: "usd",
      symbol: "USDC",
    }),
    horizonDays: z.number().finite().min(1).max(730).default(30),
    shockRange: ShockRangeSchema.default({ minPct: -40, maxPct: 40 }),
    maxLossUsd: z.number().finite().positive().max(1_000_000_000).optional(),
    crashShockPct: z
      .number()
      .finite()
      .refine((n) => Math.abs(n) >= 5 && Math.abs(n) <= 95, {
        message: "crashShockPct magnitude must be in [5, 95]",
      })
      .optional(),
    wantsBacktest90d: z.boolean().default(false),
    leverageAllowed: z.boolean().default(false),
    targetWallet: z.string().trim().min(1).max(80).optional(),
    compareSymbols: z.array(SymbolSchema).min(2).max(4).optional(),
    whaleSymbol: SymbolSchema.optional(),
    outOfScopeReason: z
      .enum(["off-topic", "evm-address", "invalid-address"])
      .optional(),
    legs: z.array(StrategyLegSchema).max(12).default([]),
  })
  .strict();

export type StrategyIR = z.infer<typeof StrategyIRSchema>;
export type StrategyIRInput = z.input<typeof StrategyIRSchema>;
