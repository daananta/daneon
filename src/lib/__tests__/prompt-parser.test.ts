import { describe, expect, it } from "vitest";
import {
  classifyPromptIntent,
  extractParamOverrides,
  extractTargetTokenSymbol,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiProtocolChainPrompt,
  isPureUnleveragedClmmLp,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  parsePromptParameters,
  projectLegacyOverrides,
  resolveIntentWithMarketPrices,
} from "@/lib/genui/intent";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { SolanaPool } from "@/lib/types";

const FOUR_STEP_VI_PROMPT =
  "Tôi có 100 SOL muốn chạy chuỗi 4 bước liên kết: Bước 1 stake 100 SOL qua Jito nhận jitoSOL (lãi 7%/năm), Bước 2 thế chấp toàn bộ jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), Bước 3 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 4 ghép cặp SOL và phần USDC còn lại nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày, bảng sốc giá SOL -30% đến +40% và dựng chuỗi quy trình thực thi 4 bước nối tiếp.";

describe("Clause-scoped semantic prompt parser & multi-protocol intent router", () => {
  it("parses the 4-step VI Jito -> Kamino -> Jupiter -> Orca chain with zero capital/range/intent corruption", () => {
    const parsed = parsePromptParameters(FOUR_STEP_VI_PROMPT);

    // 1. Token-denominated principal is NEVER misread as $100 USD
    expect(parsed.capital.principal).toMatchObject({
      amount: 100,
      unit: "SOL",
      denomination: "token",
      role: "principal",
    });
    expect(parsed.capital.resolvedUsd).toBeNull();
    expect(parsed.capital.explicitBorrowUsd).toBeNull();

    // Unpriced legacy overrides must NOT emit capitalUsd: 100
    const unpricedOverrides = extractParamOverrides(FOUR_STEP_VI_PROMPT);
    expect(unpricedOverrides.capitalUsd).toBeUndefined();
    expect(unpricedOverrides.rangeMinPct).toBe(-15);
    expect(unpricedOverrides.rangeMaxPct).toBe(15);
    expect(unpricedOverrides.horizonDays).toBe(30);

    // 2. CLMM LP range (±15%) is strictly separated from shock table bounds (-30%..+40%)
    expect(parsed.lpRange).toEqual({
      lowerPct: 15,
      upperPct: 15,
      symmetric: true,
    });
    expect(parsed.shockRange).toEqual({
      minPct: -30,
      maxPct: 40,
    });
    expect(parsed.pointShockPct).toBeNull();
    expect(parsed.horizonDays).toBe(30);

    // 3. Protocol rates, LTV, and step swap ratio cleanly extracted without conflating LTV vs leverage
    expect(parsed.staking).toEqual({
      protocol: "jito",
      inputSymbol: "SOL",
      outputSymbol: "jitoSOL",
      aprPct: 7,
    });
    expect(parsed.lending).toMatchObject({
      protocol: "kamino",
      collateralSymbol: "jitoSOL",
      borrowSymbol: "USDC",
      ltvPct: 40,
      borrowAprPct: 8,
    });
    expect(parsed.lending?.leverageX).toBeUndefined();
    expect(parsed.lp).toMatchObject({
      protocol: "orca",
      pairSymbols: ["SOL", "USDC"],
      borrowSwapToBasePct: 50,
    });

    // 4. Zero false portfolio allocation weights from 7%, 40%, 8%, 50%
    expect(parsed.allocationLegs).toEqual([]);

    // 5. Exactly 4 ordered protocol steps (output clause "Tính giá thanh lý Kamino" does NOT add a 5th step!)
    expect(parsed.protocolSteps).toHaveLength(4);
    expect(parsed.protocolSteps.map((s) => [s.protocol, s.action])).toEqual([
      ["jito", "stake"],
      ["kamino", "collateral_borrow"],
      ["jupiter", "swap"],
      ["orca", "lp_deposit"],
    ]);
    expect(parsed.protocolSteps[0]).toMatchObject({
      inputSymbol: "SOL",
      outputSymbol: "jitoSOL",
      aprPct: 7,
    });
    expect(parsed.protocolSteps[1]).toMatchObject({
      inputSymbol: "jitoSOL",
      outputSymbol: "USDC",
      ltvPct: 40,
      aprPct: 8,
    });
    expect(parsed.protocolSteps[2]).toMatchObject({
      inputSymbol: "USDC",
      outputSymbol: "SOL",
      fractionPct: 50,
    });
    expect(parsed.protocolSteps[3]).toMatchObject({
      inputSymbol: "SOL+USDC",
      outputSymbol: "SOL/USDC",
      range: { lowerPct: 15, upperPct: 15, symmetric: true },
    });

    // 6. Requested deliverables captured
    expect(parsed.requestedOutputs).toEqual({
      liquidationPrice: true,
      netPnl: true,
      shockTable: true,
      executionPipeline: true,
      expectedStepCount: 4,
      historicalBacktest: false,
    });

    // 7. Canonical intent routing + live valuation
    const rawIntent = classifyPromptIntent(FOUR_STEP_VI_PROMPT, undefined, { locale: "vi" });
    expect(rawIntent.primaryIntent).toBe("multi-protocol-chain");
    expect(rawIntent.primarySymbol).toBe("SOL");
    expect(rawIntent.flags).toMatchObject({
      hasLeverageOrBorrow: true,
      hasLiquidStaking: true,
      hasClmmLp: true,
      hasMultiStepExecution: true,
      hasExplicitShockTable: true,
      hasLiquidationRequest: true,
      isSequentialChain: true,
    });
    expect(isMultiProtocolChainPrompt(FOUR_STEP_VI_PROMPT)).toBe(true);
    expect(isMultiBranchAllocationPrompt(FOUR_STEP_VI_PROMPT)).toBe(false);
    expect(isUnleveragedLpVsHodlPrompt(FOUR_STEP_VI_PROMPT)).toBe(false);
    expect(isHistoricalBacktestPrompt(FOUR_STEP_VI_PROMPT)).toBe(false);
    expect(isQuickVerdictPrompt(FOUR_STEP_VI_PROMPT)).toBe(false);

    // Valuation with live SOL price ($60.72 -> $6,072)
    const valuedIntent = resolveIntentWithMarketPrices(rawIntent, { SOL: 60.72 });
    expect(valuedIntent.params.capital.resolvedUsd).toBe(6_072);
    expect(valuedIntent.params.capital.valuationPriceUsd).toBe(60.72);
    expect(valuedIntent.overrides.capitalUsd).toBe(6_072);
    expect(valuedIntent.overrides.rangeMinPct).toBe(-15);
    expect(valuedIntent.overrides.rangeMaxPct).toBe(15);
  });

  it("generalizes cleanly to unseen unnumbered EN multi-protocol chains with asymmetric LP range", () => {
    const enPrompt =
      "I have 50 SOL, stake on Jito at 7.5% APY, then collateralize jitoSOL on Kamino to borrow USDC at 35% LTV (6.5% borrow APR, liquidation threshold 82%), swap 50% of borrowed USDC to SOL via Jupiter, and deposit SOL/USDC LP on Raydium -10% to +20% for 60 days. Show Kamino liquidation price and shock table -25% to +35%.";

    const ctx = classifyPromptIntent(enPrompt, undefined, {
      locale: "en",
      priceBySymbol: { SOL: 150 },
    });

    expect(ctx.primaryIntent).toBe("multi-protocol-chain");
    expect(ctx.params.capital.principal).toMatchObject({
      amount: 50,
      unit: "SOL",
      denomination: "token",
    });
    expect(ctx.params.capital.resolvedUsd).toBe(7_500);
    expect(ctx.overrides.capitalUsd).toBe(7_500);
    expect(ctx.params.lpRange).toEqual({
      lowerPct: 10,
      upperPct: 20,
      symmetric: false,
    });
    expect(ctx.params.shockRange).toEqual({
      minPct: -25,
      maxPct: 35,
    });
    expect(ctx.params.staking).toMatchObject({
      protocol: "jito",
      aprPct: 7.5,
    });
    expect(ctx.params.lending).toMatchObject({
      protocol: "kamino",
      ltvPct: 35,
      liquidationLtvPct: 82,
      borrowAprPct: 6.5,
    });
    expect(ctx.params.lp).toMatchObject({
      protocol: "raydium",
      borrowSwapToBasePct: 50,
    });
    expect(ctx.params.horizonDays).toBe(60);
    expect(ctx.params.protocolSteps.map((s) => [s.protocol, s.action])).toEqual([
      ["jito", "stake"],
      ["kamino", "collateral_borrow"],
      ["jupiter", "swap"],
      ["raydium", "lp_deposit"],
    ]);
    expect(isMultiBranchAllocationPrompt(enPrompt)).toBe(false);
  });

  it("handles sub-50 token quantities, separates principal from borrow debt, and keeps LTV distinct from leverage", () => {
    // Small token count (0.5 cbBTC @ $90,000 = $45,000) must NOT be dropped by a >= 50 floor
    const btcPrompt = "I have 0.5 cbBTC, collateralize on Kamino borrow USDC at 40% LTV and deposit LP on Meteora ±12% for 30 days";
    const btcCtx = classifyPromptIntent(btcPrompt, undefined, {
      priceBySymbol: { cbBTC: 90_000 },
    });
    expect(btcCtx.params.capital.principal).toMatchObject({
      amount: 0.5,
      unit: "cbBTC",
      denomination: "token",
    });
    expect(btcCtx.params.capital.resolvedUsd).toBe(45_000);
    expect(btcCtx.primaryIntent).toBe("multi-protocol-chain");

    // Separate principal (80 SOL) vs explicit borrow debt ($4,000 USDC)
    const borrowPrompt =
      "Tôi giữ 80 SOL, vay thêm $4,000 USDC trên Kamino lãi 12%/năm, tính giá thanh lý và dòng tiền VND";
    const borrowCtx = classifyPromptIntent(borrowPrompt, undefined, {
      priceBySymbol: { SOL: 168.5 },
    });
    expect(borrowCtx.primaryIntent).toBe("leveraged-borrow");
    expect(borrowCtx.params.capital.principal).toMatchObject({
      amount: 80,
      unit: "SOL",
      denomination: "token",
      role: "principal",
    });
    expect(borrowCtx.params.capital.explicitBorrowUsd).toBe(4_000);
    expect(borrowCtx.params.capital.resolvedUsd).toBe(13_480);
    expect(borrowCtx.params.lending?.borrowAprPct).toBe(12);
    expect(borrowCtx.params.lending?.ltvPct).toBeUndefined();
    expect(borrowCtx.params.lending?.leverageX).toBeUndefined();

    // Single-number borrow prompt with no stated principal preserves backward-compatible capitalUsd
    const simpleBorrowPrompt = "Vay $3,000 trên Kamino để rải LP SOL/USDC tính LTV";
    const simpleBorrowCtx = classifyPromptIntent(simpleBorrowPrompt);
    expect(simpleBorrowCtx.primaryIntent).toBe("leveraged-borrow");
    expect(simpleBorrowCtx.params.capital.principal).toBeNull();
    expect(simpleBorrowCtx.params.capital.explicitBorrowUsd).toBe(3_000);
    expect(projectLegacyOverrides(simpleBorrowCtx).capitalUsd).toBe(3_000);

    // Explicit leverage multiplier stays separate from LTV
    const levPrompt = "Chạy đòn bẩy 2.5x trên Kamino với vốn $5,000 lãi vay 9%/năm";
    const levParsed = parsePromptParameters(levPrompt);
    expect(levParsed.lending?.leverageX).toBe(2.5);
    expect(levParsed.lending?.ltvPct).toBeUndefined();
    expect(levParsed.lending?.borrowAprPct).toBe(9);
  });

  it("preserves parallel unleveraged multi-branch allocations without colliding with multi-protocol chains", () => {
    const split2Leg =
      "Tôi có $5,000, chia 60% mua SOL và 40% rải LP SOL/USDC ±15% trên Orca 30 ngày, tạo luồng nhiều tab và mô phỏng giao dịch qua Jupiter";
    const split3Leg =
      "Tôi có $5,000 muốn chia 50% mua Spot SOL, 30% gửi LP SOL/USDC khung -15% đến +25% trong 30 ngày, và 20% mua vàng PAXG phòng thủ, dựng bảng tính, backtest 90 ngày và chuỗi thực thi Jupiter + Orca.";
    const splitStocks =
      "Chia $4,000 thành 40% mua JUP, 40% mua cổ phiếu NVDAx và 20% giữ tiền mặt USDC phòng thủ, dựng bảng phân tích và chuỗi thực thi.";

    const ctx2 = classifyPromptIntent(split2Leg);
    expect(ctx2.primaryIntent).toBe("multi-branch-allocation");
    expect(isMultiBranchAllocationPrompt(split2Leg)).toBe(true);
    expect(isMultiProtocolChainPrompt(split2Leg)).toBe(false);
    expect(ctx2.params.allocationLegs.length).toBeGreaterThanOrEqual(2);
    expect(ctx2.params.lpRange).toEqual({ lowerPct: 15, upperPct: 15, symmetric: true });

    const ctx3 = classifyPromptIntent(split3Leg);
    expect(ctx3.primaryIntent).toBe("multi-branch-allocation");
    expect(isMultiBranchAllocationPrompt(split3Leg)).toBe(true);
    expect(isMultiProtocolChainPrompt(split3Leg)).toBe(false);
    expect(isHistoricalBacktestPrompt(split3Leg)).toBe(false);
    expect(ctx3.params.lpRange).toEqual({ lowerPct: 15, upperPct: 25, symmetric: false });

    const ctxStocks = classifyPromptIntent(splitStocks);
    expect(ctxStocks.primaryIntent).toBe("multi-branch-allocation");
    expect(isMultiBranchAllocationPrompt(splitStocks)).toBe(true);
    expect(ctxStocks.params.allocationLegs).toHaveLength(3);
  });

  it("supports 2-step chains, shock-only prompts without LP range leakage, and venue-aware token extraction", () => {
    // 2-step Jito -> Kamino chain without LP
    const twoStepStakeBorrow =
      "Stake 50 SOL qua Jito nhận jitoSOL (lãi 7%/năm) rồi thế chấp trên Kamino vay USDC ở LTV 45%";
    const ctx2Step = classifyPromptIntent(twoStepStakeBorrow);
    expect(ctx2Step.primaryIntent).toBe("multi-protocol-chain");
    expect(ctx2Step.params.protocolSteps.map((s) => [s.protocol, s.action])).toEqual([
      ["jito", "stake"],
      ["kamino", "collateral_borrow"],
    ]);

    // Shock table without any LP range must NEVER set rangeMinPct/rangeMaxPct
    const shockOnly = "Bảng sốc giá SOL -30% đến +40% khi giữ 100 SOL";
    const shockParsed = parsePromptParameters(shockOnly);
    expect(shockParsed.shockRange).toEqual({ minPct: -30, maxPct: 40 });
    expect(shockParsed.lpRange).toBeNull();
    expect(projectLegacyOverrides(shockParsed).rangeMinPct).toBeUndefined();
    expect(projectLegacyOverrides(shockParsed).rangeMaxPct).toBeUndefined();

    // Venue-aware symbol extraction: "trên Orca" / "trên Drift" must not hijack traded token
    expect(extractTargetTokenSymbol("Nạp LP trên Orca cho cặp WIF/USDC khung ±15%")).toBe("WIF");
    expect(extractTargetTokenSymbol("Thế chấp JUP trên Drift vay USDC LTV 35%")).toBe("JUP");
    expect(extractTargetTokenSymbol("Phân tích token ORCA với vốn $5,000")).toBe("ORCA");
  });

  it("preserves exact backward-compatible extractParamOverrides projection", () => {
    const legacyPrompt =
      "Vốn $15k, khung -12% đến +24%, SOL sập 30%, phòng vệ 35%, vàng 25%, usdc 15% trong 60 ngày";
    expect(extractParamOverrides(legacyPrompt)).toEqual({
      capitalUsd: 15_000,
      rangeMinPct: -12,
      rangeMaxPct: 24,
      shockPct: -30,
      hedgeShiftPct: 35,
      goldWeightPct: 25,
      usdcWeightPct: 15,
      horizonDays: 60,
    });
  });

  it("never misparses comma-formatted USD amounts like '$6,193 jitoSOL' as '193 jitoSOL' tokens", () => {
    const paxgDrillDownPrompt =
      "Từ kế hoạch $6,193 jitoSOL ±15% trong 30 ngày, chia thêm 25% sang khiên phòng vệ vàng PAXG và xây chuỗi thực thi nhiều bước.";
    const parsed = parsePromptParameters(paxgDrillDownPrompt);

    expect(parsed.capital.principal).toMatchObject({
      amount: 6_193,
      unit: "USD",
      denomination: "usd",
      role: "principal",
    });
    expect(parsed.capital.resolvedUsd).toBe(6_193);
    expect(extractParamOverrides(paxgDrillDownPrompt).capitalUsd).toBe(6_193);
    expect(parsed.lpRange).toEqual({
      lowerPct: 15,
      upperPct: 15,
      symmetric: true,
    });
    expect(parsed.horizonDays).toBe(30);
    expect(parsed.goldWeightPct).toBe(25);

    // Additional comma/decimal currency + token adjacency regression cases
    expect(parsePromptParameters("Đầu tư $12,500 SOL vào LP Orca ±15%").capital.principal).toMatchObject({
      amount: 12_500,
      denomination: "usd",
    });
    expect(parsePromptParameters("Deploy $1,234.50 WETH into CLMM ±10%").capital.principal).toMatchObject({
      amount: 1_235,
      denomination: "usd",
    });
  });

  it("extracts asymmetric pure unleveraged CLMM LP vs Spot (Scenario 2) cleanly and rejects leveraged/backtest/verdict/multi-branch prompts", () => {
    const scenario2Vi =
      "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng -12% đến +20% trong 30 ngày, so sánh với giữ Spot";

    const parsed = parsePromptParameters(scenario2Vi);
    expect(parsed.capital.resolvedUsd).toBe(5_000);
    expect(parsed.lpRange).toEqual({
      lowerPct: 12,
      upperPct: 20,
      symmetric: false,
    });
    expect(parsed.lpRangeLowerPct).toBe(12);
    expect(parsed.lpRangeUpperPct).toBe(20);
    expect(parsed.horizonDays).toBe(30);
    expect(parsed.lp?.pairSymbols).toEqual(["SOL", "USDC"]);
    expect(parsed.lending).toBeNull();
    expect(parsed.staking).toBeNull();

    expect(isPureUnleveragedClmmLp(scenario2Vi, parsed)).toBe(true);
    expect(isUnleveragedLpVsHodlPrompt(scenario2Vi, parsed)).toBe(true);
    expect(isMultiBranchAllocationPrompt(scenario2Vi, parsed)).toBe(false);
    expect(isMultiProtocolChainPrompt(scenario2Vi, parsed)).toBe(false);
    expect(isQuickVerdictPrompt(scenario2Vi, parsed)).toBe(false);

    const ctx = classifyPromptIntent(scenario2Vi, undefined, { locale: "vi" });
    expect(ctx.primaryIntent).toBe("unleveraged-clmm-lp");
    expect(ctx.primarySymbol).toBe("SOL");
    expect(ctx.flags.isPureUnleveragedClmmLp).toBe(true);
    expect(ctx.flags.hasClmmLp).toBe(true);
    expect(ctx.flags.hasLeverageOrBorrow).toBe(false);
    expect(ctx.flags.hasLiquidStaking).toBe(false);
    expect(ctx.overrides).toMatchObject({
      capitalUsd: 5_000,
      rangeMinPct: -12,
      rangeMaxPct: 20,
      horizonDays: 30,
    });

    // Additional EN, separate lower/upper phrasing, and non-SOL pairs
    const scenario2En =
      "Simulate depositing $10,000 into JUP/USDC Orca LP asymmetric range -12% to +20% for 45 days vs holding Spot";
    const ctxEn = classifyPromptIntent(scenario2En, undefined, { locale: "en" });
    expect(ctxEn.primaryIntent).toBe("unleveraged-clmm-lp");
    expect(ctxEn.flags.isPureUnleveragedClmmLp).toBe(true);
    expect(ctxEn.params.lpRangeLowerPct).toBe(12);
    expect(ctxEn.params.lpRangeUpperPct).toBe(20);
    expect(ctxEn.params.lp?.pairSymbols).toEqual(["JUP", "USDC"]);
    expect(ctxEn.params.horizonDays).toBe(45);

    const explicitBoundsVi =
      "Nạp $8,000 vào pool LP WIF/SOL trên Raydium biên dưới 12%, biên trên 20% trong 30 ngày";
    const parsedBounds = parsePromptParameters(explicitBoundsVi);
    expect(parsedBounds.lpRange).toEqual({
      lowerPct: 12,
      upperPct: 20,
      symmetric: false,
    });
    expect(parsedBounds.lp?.pairSymbols).toEqual(["WIF", "SOL"]);
    expect(isPureUnleveragedClmmLp(explicitBoundsVi, parsedBounds)).toBe(true);

    // Negative guards: MUST NEVER flag leveraged, staked, multi-branch, backtest, verdict, surgery, loss-budget, or goal-seek prompts
    const nonPureCases = [
      FOUR_STEP_VI_PROMPT,
      "Vay $3,000 trên Kamino để rải LP SOL/USDC tính LTV",
      "Chia $5,000: 60% mua Spot SOL và 40% nạp LP SOL/USDC ±15% trong 30 ngày",
      "Backtest 90 ngày thật cho LP SOL/USDC khung ±15% vốn $5,000",
      "Kiểm tra an toàn BONK với $1,000, có nên vào lệnh không?",
      "Vào $1,000 BONK trên Raydium an toàn không?",
      "Phẫu thuật ví Demo $1K chuyển sang phòng thủ",
      "Quét pool uy tín, vốn $5,000 không muốn lỗ quá $600 đề xuất 3 phương án",
      "Cần bao nhiêu vốn nạp LP SOL/USDC để kiếm $500/tháng?",
      "Thêm thanh trượt phí trượt giá 0.5%",
    ];
    for (const prompt of nonPureCases) {
      expect(isPureUnleveragedClmmLp(prompt), `Unexpected pure-LP match for: "${prompt}"`).toBe(
        false,
      );
    }
  });

  it("verifies asymmetric CLMM LP ranges in semantic-fidelity (5/5 exact on -12%/+20%, flags symmetric ±20% + Kamino hallucination)", () => {
    const scenario2Vi =
      "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng -12% đến +20% trong 30 ngày, so sánh với giữ Spot";
    const intentCtx = classifyPromptIntent(scenario2Vi, undefined, { locale: "vi" });

    const mockPool: SolanaPool = {
      address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
      name: "SOL / USDC",
      baseSymbol: "SOL",
      quoteSymbol: "USDC",
      baseMint: "So11111111111111111111111111111111111111112",
      quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      dexId: "orca",
      dexName: "Orca Whirlpool",
      priceUsd: 100,
      priceChange24h: 1.5,
      volume24hUsd: 30_000_000,
      reserveUsd: 25_000_000,
      fdvUsd: 35_000_000_000,
      buys24h: 5_000,
      sells24h: 4_800,
      poolCreatedAt: "2024-01-01T00:00:00Z",
      feeTierBps: 4,
      estimatedBaseApr: 35,
      healthScore: 98,
      healthLabel: "Strong",
      isSolPaired: true,
      geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
      jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
    };

    const asymmetricCleanSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "LP SOL/USDC -12%/+20% vs Spot",
      subtitle: "Mô phỏng CLMM V3 không đòn bẩy cho khung bất đối xứng -12% đến +20%",
      inputs: [
        { key: "capitalUsd", label: "Vốn LP ($)", kind: "slider", min: 500, max: 50_000, step: 250, defaultValue: 5_000, unit: "$" },
        { key: "lowerRangePct", label: "Biên dưới LP (%)", kind: "slider", min: 5, max: 60, step: 1, defaultValue: 12, unit: "%" },
        { key: "upperRangePct", label: "Biên trên LP (%)", kind: "slider", min: 5, max: 100, step: 1, defaultValue: 20, unit: "%" },
        { key: "timeInRangePct", label: "Thời gian trong khung (%)", kind: "slider", min: 10, max: 100, step: 1, defaultValue: 75, unit: "%" },
        { key: "horizonDays", label: "Kỳ hạn (ngày)", kind: "slider", min: 7, max: 180, step: 1, defaultValue: 30, unit: "ngày" },
        { key: "shockPct", label: "Biến động giá SOL (%)", kind: "slider", min: -50, max: 80, step: 1, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "pa", formula: "spotPrice * max(1 - lowerRangePct / 100, 0.05)" },
        { key: "pb", formula: "spotPrice * (1 + upperRangePct / 100)" },
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Giá sàn khung (Pa)", formula: "pa", format: "price" },
            { label: "Giá trần khung (Pb)", formula: "pb", format: "price" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "step_swap",
          protocol: "jupiter",
          action: "swap",
          title: "Đổi USDC sang SOL",
          inputSymbol: "USDC",
          outputSymbol: "SOL",
          amountFormula: "capitalUsd * 0.5",
          feedsLpStepId: "step_lp",
        },
        {
          id: "step_lp",
          protocol: "orca",
          action: "lp",
          title: "Nạp LP SOL/USDC trên Orca",
          inputSymbol: "SOL",
          secondaryInputSymbol: "USDC",
          outputSymbol: "SOL/USDC",
          amountFormula: "capitalUsd",
          rangeLowFormula: "lowerRangePct",
          rangeHighFormula: "upperRangePct",
        },
      ],
    };

    const exactRes = verifySpecSemanticFidelity(intentCtx, asymmetricCleanSpec, mockPool);
    expect(exactRes.status, `Unexpected issues: ${exactRes.issues.join("; ")}`).toBe("exact");
    expect(exactRes.checksPassed).toBe(5);
    expect(exactRes.missingParams).toEqual([]);
    expect(exactRes.issues).toEqual([]);

    // Hallucinated LLM spec: 2x Kamino borrow + symmetric ±20% range must be caught as mismatch!
    const hallucinatedKaminoSymSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "SOL Borrow + LP Cashflow Lab",
      subtitle: "2x leverage Kamino borrow LP",
      inputs: [
        { key: "capitalUsd", label: "Own Equity", kind: "slider", min: 500, max: 50_000, step: 250, defaultValue: 5_000, unit: "$" },
        { key: "leverageX", label: "Leverage", kind: "slider", min: 1, max: 3, step: 0.5, defaultValue: 2, unit: "x" },
        { key: "rangePct", label: "CLMM Range ±%", kind: "slider", min: 5, max: 60, step: 1, defaultValue: 20, unit: "%" },
        { key: "horizonDays", label: "Horizon", kind: "slider", min: 7, max: 180, step: 1, defaultValue: 30, unit: "d" },
      ],
      computed: [
        { key: "pa", formula: "spotPrice * max(1 - rangePct / 100, 0.05)" },
        { key: "pb", formula: "spotPrice * (1 + rangePct / 100)" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Pa", formula: "pa", format: "price" }] },
      ],
      executionSteps: [
        {
          id: "step_borrow",
          protocol: "kamino",
          action: "borrow",
          title: "Borrow USDC on Kamino",
          inputSymbol: "SOL",
          outputSymbol: "USDC",
          amountFormula: "capitalUsd",
        },
      ],
    };

    const badRes = verifySpecSemanticFidelity(intentCtx, hallucinatedKaminoSymSpec, mockPool);
    expect(badRes.status).toBe("mismatch");
    expect(badRes.missingParams).toContain("lpRange (-12%/+20%)");
    expect(badRes.issues.some((i) => /unrequested leverage\/borrow/i.test(i))).toBe(true);
  });
});
