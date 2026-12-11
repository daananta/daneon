import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  formatGenUiValue,
  parseAndNormalizeGenUiAppSpec,
  validateGenUiSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { localizeGenUiSpecForLocale } from "@/lib/genui/localize-spec";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import {
  buildAstGroundedReplySummary,
  buildDefaultTitle,
  compileStrategyIR,
  recompileGenUiSpecForLocale,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { rehydratePatchedSpec } from "@/lib/strategy-ir/computed-compactor";
import { STRATEGY_IR_SYSTEM_PROMPT } from "@/lib/strategy-ir/prompt";
import type { SolanaPool } from "@/lib/types";

const PAXG_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

const SOL_POOL: SolanaPool = {
  address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 100,
  priceChange24h: 1.5,
  volume24hUsd: 80_000_000,
  reserveUsd: 25_000_000,
  buys24h: 20_000,
  sells24h: 19_000,
  feeTierBps: 25,
  estimatedBaseApr: 45,
  fdvUsd: 50_000_000_000,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const PAXG_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "PAXGPool11111111111111111111111111111111111",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  baseMint: PAXG_MINT,
  priceUsd: 3_000,
  estimatedBaseApr: 12,
};

const WIF_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx",
  name: "WIF / USDC",
  baseSymbol: "WIF",
  baseMint: WIF_MINT,
  priceUsd: 0.5,
  estimatedBaseApr: 65,
};

function makeEvidence(overrides: Partial<GatheredEvidence> = {}): GatheredEvidence {
  return {
    pools: [SOL_POOL, PAXG_POOL, WIF_POOL],
    primaryPool: SOL_POOL,
    poolsByMint: {
      [SOL_MINT]: SOL_POOL,
      [PAXG_MINT]: PAXG_POOL,
      [WIF_MINT]: WIF_POOL,
    },
    risk: null,
    jupiter: null,
    volatility: null,
    ...overrides,
  };
}

const VI_DIACRITIC_RE =
  /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

describe("Trader UX & Advisory Semantics — Taxonomy, AST Summary, Compositional Naming & Tiered Inputs", () => {
  it("enforces summary-builder.ts < 150 lines with 0 Regex and embeds Asset Risk Taxonomy in prompt.ts", () => {
    const sbPath = path.resolve(process.cwd(), "src/lib/strategy-ir/summary-builder.ts");
    const content = fs.readFileSync(sbPath, "utf8");
    const lineCount = content.split("\n").length;
    expect(lineCount, `summary-builder.ts has ${lineCount} lines (must be < 150)`).toBeLessThan(150);
    expect(content.includes("new RegExp")).toBe(false);
    expect(content.includes(".replace(/")).toBe(false);
    expect(content.includes(".match(/")).toBe(false);
    expect(content.includes(".test(")).toBe(false);

    // Asset Risk Taxonomy in system prompt distinguishes Volatile/Beta-1 vs Defensive Crash Hedges
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain("Asset Risk Taxonomy");
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain("Volatile / Beta-1");
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain("Defensive Crash Hedges");
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain("jitoSOL");
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain("PAXG");
    expect(STRATEGY_IR_SYSTEM_PROMPT).toContain(">= 40-50%");
  });

  it("summary-builder matches evaluateGenUiApp bit-for-bit at 0% and shockMin across diverse strategies (EN & VI)", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);
    const scenarios = [
      {
        name: "single-branch CLMM LP",
        raw: {
          mode: "strategy",
          locale: "vi",
          capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
          horizonDays: 30,
          shockRange: { minPct: -40, maxPct: 40 },
          leverageAllowed: false,
          legs: [
            { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
          ],
        },
        expectVi: ["không đòn bẩy 0x", "LP SOL/USDC (±15%)"],
        expectEn: ["unleveraged 0x", "LP SOL/USDC (±15%)"],
      },
      {
        name: "multi-branch defensive 15 SOL portfolio (0x)",
        raw: {
          mode: "strategy",
          locale: "vi",
          capital: { amount: 15, denomination: "token", symbol: "SOL" },
          horizonDays: 30,
          shockRange: { minPct: -40, maxPct: 40 },
          leverageAllowed: false,
          legs: [
            { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 18, upperPct: 18, funding: { source: "wallet", weightPct: 40 } },
            { id: "sup_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 40 } },
            { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
          ],
        },
        expectVi: ["15 SOL", "40%", "20%", "vàng PAXG", "giảm lỗ"],
        expectEn: ["15 SOL", "40%", "20%", "PAXG Gold", "saving"],
      },
      {
        name: "multi-branch leveraged chain with auto-repay",
        raw: {
          mode: "strategy",
          locale: "vi",
          capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
          horizonDays: 30,
          shockRange: { minPct: -40, maxPct: 40 },
          leverageAllowed: true,
          legs: [
            { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
            { id: "borrow_k", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
            { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_k", sharePct: 100 } },
            { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
            { id: "res_usdc", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
            { id: "repay_crash", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "res_usdc", targetLegId: "borrow_k" },
          ],
        },
        expectVi: ["đòn bẩy LTV 40%", "tự động trả nợ tại -25%"],
        expectEn: ["40% LTV leverage", "auto-repay at -25%"],
      },
      {
        name: "recursive Loop ×3 (loses more than Spot on crash)",
        raw: {
          mode: "strategy",
          locale: "en",
          capital: { amount: 100, denomination: "token", symbol: "SOL" },
          horizonDays: 30,
          shockRange: { minPct: -35, maxPct: 40 },
          leverageAllowed: true,
          legs: [
            { id: "st_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7.2, funding: { source: "wallet", weightPct: 100 } },
            { id: "bor_k", kind: "borrow", protocol: "kamino", collateralLegId: "st_jito", borrowAsset: "USDC", ltvPct: 45, borrowAprPct: 8, loopIterations: 3 },
          ],
        },
        expectVi: ["Lặp ×3", "lỗ thêm"],
        expectEn: ["Loop ×3", "losing"],
      },
      {
        name: "economic findings (same-protocol conflict + negative carry)",
        raw: {
          mode: "strategy",
          locale: "vi",
          capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
          horizonDays: 30,
          shockRange: { minPct: -40, maxPct: 40 },
          leverageAllowed: true,
          legs: [
            { id: "st_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
            { id: "bor_k", kind: "borrow", protocol: "kamino", collateralLegId: "st_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8.5 },
            { id: "sup_k", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6, funding: { source: "wallet", weightPct: 50 } },
          ],
        },
        expectVi: ["Lưu ý kinh tế:", "xung đột cùng tài sản USDC", "lãi suất ròng âm"],
        expectEn: ["Economic notice:", "same-asset USDC conflict", "negative carry"],
      },
      {
        name: "100% defensive supply USDC (positive even on -40% crash)",
        raw: {
          mode: "strategy",
          locale: "en",
          capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
          horizonDays: 30,
          shockRange: { minPct: -40, maxPct: 40 },
          leverageAllowed: false,
          legs: [
            { id: "sup_u", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 100 } },
          ],
        },
        expectVi: ["tốt hơn", "gửi USDC"],
        expectEn: ["beating", "USDC Supply"],
      },
    ];

    for (const sc of scenarios) {
      const validated = validateStrategyIR(sc.raw);
      expect(validated.ok, `${sc.name}: ${validated.errors.join("; ")}`).toBe(true);
      const ir = validated.ir!;

      for (const loc of ["vi", "en"] as const) {
        const compiled = compileStrategyIR(ir, makeEvidence(), { targetLocale: loc });
        const shockMin = compiled.spec.inputs.find((i) => i.key === "shockPct")!.min;
        const ev0 = evaluateGenUiApp(compiled.spec, { shockPct: 0 }, mkt);
        const evMin = evaluateGenUiApp(compiled.spec, { shockPct: shockMin }, mkt);

        const summary = compiled.replySummary;
        // Exact AST numbers at 0% and shockMin MUST appear verbatim in replySummary
        expect(summary, `[${sc.name}/${loc}] missing 0% PnL`).toContain(formatGenUiValue(ev0.computed.netPnlUsd, "usd_signed"));
        expect(summary, `[${sc.name}/${loc}] missing 0% ROI`).toContain(formatGenUiValue(ev0.computed.netRoiPct, "pct_signed"));
        expect(summary, `[${sc.name}/${loc}] missing ${shockMin}% PnL`).toContain(formatGenUiValue(evMin.computed.netPnlUsd, "usd_signed"));
        expect(summary, `[${sc.name}/${loc}] missing ${shockMin}% ROI`).toContain(formatGenUiValue(evMin.computed.netRoiPct, "pct_signed"));
        expect(summary, `[${sc.name}/${loc}] missing ${shockMin}% Spot HODL`).toContain(formatGenUiValue(evMin.computed.hodlPnlUsd, "usd_signed"));

        // Direct summary-builder invocation must match compiler.replySummary identically
        expect(
          buildAstGroundedReplySummary(ir, compiled.spec, compiled.primary, compiled.economicFindings, loc),
        ).toBe(summary);

        // Strict locale purity (0 EN/VI cross-leakage)
        if (loc === "en") {
          expect(summary, `[${sc.name}/en] leaked Vietnamese: ${summary}`).not.toMatch(VI_DIACRITIC_RE);
          for (const tok of sc.expectEn) expect(summary).toContain(tok);
        } else {
          for (const badEn of ["unleveraged", "Flat market", "Economic notice", "Negative carry", "Supply (", "Reserve", "Gold", "Drag the"]) {
            expect(summary, `[${sc.name}/vi] leaked English "${badEn}": ${summary}`).not.toContain(badEn);
          }
          for (const tok of sc.expectVi) expect(summary).toContain(tok);
        }
      }
    }

    // Also verify Loss-Budget 3-option desk & Token-Audit summary exactness
    const auditIr = validateStrategyIR({
      mode: "token-audit",
      locale: "vi",
      capital: { amount: 2_500, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      leverageAllowed: false,
      legs: [{ id: "buy_wif", kind: "spot", asset: "WIF", stopLossPct: 15, takeProfitPct: 35, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const wifMkt = buildGenUiMarketContext(WIF_POOL);
    for (const loc of ["vi", "en"] as const) {
      const auditCompiled = compileStrategyIR(auditIr, makeEvidence({ primaryPool: WIF_POOL }), { targetLocale: loc });
      const ev0 = evaluateGenUiApp(auditCompiled.spec, { shockPct: 0 }, wifMkt);
      const evMin = evaluateGenUiApp(auditCompiled.spec, { shockPct: -30 }, wifMkt);
      expect(auditCompiled.replySummary).toContain(formatGenUiValue(ev0.computed.netPnlUsd, "usd_signed"));
      expect(auditCompiled.replySummary).toContain(formatGenUiValue(evMin.computed.netPnlUsd, "usd_signed"));
      expect(auditCompiled.spec.inputs.find((i) => i.key === "slippagePct")?.tier).toBe("advanced");
      expect(auditCompiled.spec.inputs.find((i) => i.key === "stopLossPct")?.tier).toBe("core");
      expect(auditCompiled.spec.inputs.find((i) => i.key === "takeProfitPct")?.tier).toBe("core");
      if (loc === "en") expect(auditCompiled.replySummary).not.toMatch(VI_DIACRITIC_RE);
    }

    const lossIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 12_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 14,
      maxLossUsd: 1_800,
      crashShockPct: -45,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    for (const loc of ["vi", "en"] as const) {
      const lossCompiled = compileStrategyIR(lossIr, makeEvidence(), { targetLocale: loc });
      const ev = evaluateGenUiApp(lossCompiled.spec, undefined, mkt);
      expect(lossCompiled.replySummary).toContain(formatGenUiValue(ev.computed.balExpectedYieldUsd, "usd_signed"));
      expect(lossCompiled.replySummary).toContain(formatGenUiValue(ev.computed.balCrashLossUsd, "usd_signed"));
      if (loc === "en") expect(lossCompiled.replySummary).not.toMatch(VI_DIACRITIC_RE);
    }

    // Edge case: primary.pool === null uses primary.priceUsd cleanly without NaN
    const nullPoolCompiled = compileStrategyIR(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 10, denomination: "token", symbol: "PAXG" },
        horizonDays: 30,
        leverageAllowed: false,
        legs: [{ id: "sp_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 100 } }],
      }).ir!,
      makeEvidence({ primaryPool: null, pools: [], poolsByMint: {} }),
      { targetLocale: "en" },
    );
    expect(nullPoolCompiled.replySummary).toContain("$30,000");
    expect(nullPoolCompiled.replySummary).not.toContain("NaN");
  });

  it("buildDefaultTitle distinguishes single-branch vs multi-branch portfolios cleanly in EN and VI", () => {
    const parse = (raw: unknown) => validateStrategyIR(raw).ir!;

    // Single-branch CLMM LP
    const singleLp = parse({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      leverageAllowed: false,
      legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    });
    expect(buildDefaultTitle(singleLp, "SOL", "vi").title).toBe("CLMM LP SOL/USDC");
    expect(buildDefaultTitle(singleLp, "SOL", "en").title).toBe("SOL/USDC CLMM LP");

    // Multi-branch 2-leg: 40% SOL/USDC LP + 60% Kamino USDC Supply -> MUST NOT truncate to "SOL CLMM LP"!
    const twoLeg = parse({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 15, denomination: "token", symbol: "SOL" },
      leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 40 } },
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 60 } },
      ],
    });
    const twoVi = buildDefaultTitle(twoLeg, "SOL", "vi");
    const twoEn = buildDefaultTitle(twoLeg, "SOL", "en");
    expect(twoVi.title).toContain("Gửi USDC");
    expect(twoVi.title).toContain("LP SOL/USDC");
    expect(twoVi.badge).toContain("2 nhánh");
    expect(twoEn.title).toContain("USDC Supply");
    expect(twoEn.title).toContain("SOL/USDC LP");
    expect(twoEn.badge).toContain("2-Leg Portfolio");
    expect(twoEn.title).not.toMatch(VI_DIACRITIC_RE);

    // Multi-branch 3-leg: 40% LP + 40% Supply + 20% PAXG
    const threeLeg = parse({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 15, denomination: "token", symbol: "SOL" },
      leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 40 } },
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 40 } },
        { id: "gold1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
      ],
    });
    const threeVi = buildDefaultTitle(threeLeg, "SOL", "vi");
    const threeEn = buildDefaultTitle(threeLeg, "SOL", "en");
    expect(threeVi.title).toBe("LP SOL + Gửi USDC + Vàng PAXG");
    expect(threeVi.badge).toBe("Danh mục 3 nhánh · 0x");
    expect(threeEn.title).toBe("SOL LP + USDC Supply + PAXG Gold");
    expect(threeEn.badge).toBe("3-Leg Portfolio · 0x");

    // Multi-branch 4-leg: summarizes lead 2 + (+2 legs/nhánh)
    const fourLeg = parse({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      leverageAllowed: false,
      legs: [
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 40 } },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 30 } },
        { id: "gold1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
        { id: "res1", kind: "reserve", asset: "USDT", funding: { source: "wallet", weightPct: 10 } },
      ],
    });
    expect(buildDefaultTitle(fourLeg, "SOL", "vi").title).toContain("(+2 nhánh)");
    expect(buildDefaultTitle(fourLeg, "SOL", "en").title).toContain("(+2 legs)");

    // Multi-branch leveraged 3-leg (chain + PAXG + USDC)
    const levMulti = parse({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "b1", sharePct: 100 } },
        { id: "gold1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
      ],
    });
    expect(buildDefaultTitle(levMulti, "SOL", "vi").title).toBe("Chuỗi SOL-LP + Vàng PAXG + USDC");
    expect(buildDefaultTitle(levMulti, "SOL", "vi").badge).toContain("Đòn bẩy");
    expect(buildDefaultTitle(levMulti, "SOL", "en").title).toBe("SOL-LP Chain + PAXG Gold + USDC");
    expect(buildDefaultTitle(levMulti, "SOL", "en").badge).toContain("Leveraged");

    // Single-branch coverage: DCA, Stake, Supply, Reserve, Spot PAXG, Loop x3, DeFi Chain, 90d Backtest (single vs multi)
    const dcaSingle = parse({
      mode: "strategy", locale: "en", capital: { amount: 5_000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false,
      legs: [{ id: "d1", kind: "dca", asset: "SOL", tranches: [{ weightPct: 50, triggerDropPct: 0 }, { weightPct: 50, triggerDropPct: -10 }], funding: { source: "wallet", weightPct: 100 } }],
    });
    expect(buildDefaultTitle(dcaSingle, "SOL", "vi").title).toBe("DCA SOL");
    expect(buildDefaultTitle(dcaSingle, "SOL", "en").title).toBe("SOL DCA Ladder");

    const supSingle = parse({
      mode: "strategy", locale: "en", capital: { amount: 5_000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false,
      legs: [{ id: "s1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 100 } }],
    });
    expect(buildDefaultTitle(supSingle, "SOL", "vi").title).toBe("Gửi lãi USDC (0x)");
    expect(buildDefaultTitle(supSingle, "SOL", "en").title).toBe("USDC Supply (0x)");

    const loopSingle = parse({
      mode: "strategy", locale: "en", capital: { amount: 50, denomination: "token", symbol: "SOL" }, horizonDays: 30, leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40, loopIterations: 3 },
      ],
    });
    expect(buildDefaultTitle(loopSingle, "SOL", "vi").title).toBe("Lặp ×3 SOL (30 ngày)");
    expect(buildDefaultTitle(loopSingle, "SOL", "en").title).toBe("SOL Loop ×3 (30d)");

    const btMulti = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" }, horizonDays: 90, wantsBacktest90d: true, leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 60 } },
        { id: "g1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 40 } },
      ],
    });
    expect(buildDefaultTitle(btMulti, "SOL", "vi").title).toContain("LP SOL + Vàng PAXG");
    expect(buildDefaultTitle(btMulti, "SOL", "en").title).toContain("SOL LP + PAXG Gold");
    expect(buildDefaultTitle(btMulti, "SOL", "en").badge.length).toBeLessThanOrEqual(60);
  });

  it("tags core vs advanced input tiers accurately, preserves AST evaluation & backward compatibility", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 1. Multi-leg strategy with LP + Supply + Stake + Borrow checks exact tier assignment
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 15, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 40 } },
        { id: "bor_k", kind: "borrow", protocol: "kamino", collateralLegId: "st_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "bor_k", sharePct: 100 } },
        { id: "sup_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 60 } },
      ],
    }).ir!;
    const compiled = compileStrategyIR(ir, makeEvidence(), { targetLocale: "en" });
    const tierByKey = new Map(compiled.spec.inputs.map((i) => [i.key, i.tier]));

    // Core trader decisions
    expect(tierByKey.get("capitalQty")).toBe("core");
    expect(tierByKey.get("shockPct")).toBe("core");
    expect(tierByKey.get("horizonDays")).toBe("core");
    expect(tierByKey.get("w_st_jito")).toBe("core");
    expect(tierByKey.get("ltvPct")).toBe("core");
    expect(tierByKey.get("rangePct")).toBe("core");

    // Advanced market assumptions / deep config
    expect(tierByKey.get("stakeApyPct")).toBe("advanced");
    expect(tierByKey.get("borrowAprPct")).toBe("advanced");
    expect(tierByKey.get("supplyAprPct")).toBe("advanced");
    expect(tierByKey.get("swapToBasePct")).toBe("advanced");

    // 2. AST evaluation uses advanced inputs live (changing supplyAprPct moves netPnlUsd!)
    const evDefault = evaluateGenUiApp(compiled.spec, undefined, mkt);
    const evBoostedSupply = evaluateGenUiApp(compiled.spec, { supplyAprPct: 20 }, mkt);
    expect(evDefault.formulaErrors).toEqual([]);
    expect(evBoostedSupply.formulaErrors).toEqual([]);
    expect(evBoostedSupply.computed.netPnlUsd).toBeGreaterThan(evDefault.computed.netPnlUsd);

    // 3. Round-trip through parseAndNormalizeGenUiAppSpec, localizeGenUiSpecForLocale, and recompileGenUiSpecForLocale preserves tier
    const reparsed = parseAndNormalizeGenUiAppSpec(compiled.spec);
    expect(reparsed).not.toBeNull();
    expect(reparsed!.inputs.map((i) => [i.key, i.tier])).toEqual(compiled.spec.inputs.map((i) => [i.key, i.tier]));

    const localized = localizeGenUiSpecForLocale(compiled.spec, "vi");
    expect(localized.inputs.map((i) => [i.key, i.tier])).toEqual(compiled.spec.inputs.map((i) => [i.key, i.tier]));

    const recompiledVi = recompileGenUiSpecForLocale(compiled.spec, "vi");
    expect(recompiledVi.spec.inputs.map((i) => [i.key, i.tier])).toEqual(compiled.spec.inputs.map((i) => [i.key, i.tier]));

    // 4. 100% backward compatibility with legacy spec omitting `tier`
    const legacySpec: GenUiAppSpec = {
      ...compiled.spec,
      inputs: compiled.spec.inputs.map((inp) => {
        const rest = { ...inp };
        delete rest.tier;
        return rest;
      }),
    };
    expect(validateGenUiSpec(legacySpec, mkt).ok).toBe(true);
    const evLegacy = evaluateGenUiApp(legacySpec, { shockPct: -20, supplyAprPct: 12 }, mkt);
    const evTiered = evaluateGenUiApp(compiled.spec, { shockPct: -20, supplyAprPct: 12 }, mkt);
    expect(evLegacy.computed.netEquityUsd).toBeCloseTo(evTiered.computed.netEquityUsd, 8);
    expect(evLegacy.computed.netPnlUsd).toBeCloseTo(evTiered.computed.netPnlUsd, 8);

    // 5. Core-over-Advanced prioritization under >12 candidate sliders keeps trader controls interactive
    const heavyIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 50_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 30 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8.5 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 10, upperPct: 20, funding: { source: "leg", legId: "b1", sharePct: 100 } },
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6, funding: { source: "wallet", weightPct: 25 } },
        { id: "sup2", kind: "supply", protocol: "marginfi", asset: "SOL", aprPct: 4, funding: { source: "wallet", weightPct: 25 } },
        { id: "sp1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
        { id: "b2", kind: "borrow", protocol: "marginfi", collateralLegId: "sp1", borrowAsset: "SOL", ltvPct: 35, borrowAprPct: 7.5 },
        { id: "trig1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "sup1", targetLegId: "b1" },
      ],
    }).ir!;
    const heavyCompiled = compileStrategyIR(heavyIr, makeEvidence(), { targetLocale: "en" });
    expect(heavyCompiled.spec.inputs.length).toBeLessThanOrEqual(12);
    expect(heavyCompiled.spec.inputs.some((i) => i.key === "triggerPct")).toBe(true);
    expect(heavyCompiled.spec.inputs.some((i) => i.key === "lowerRangePct")).toBe(true);
    expect(heavyCompiled.spec.inputs.some((i) => i.key === "upperRangePct")).toBe(true);
    expect(heavyCompiled.spec.mathAudit?.verified).toBe(true);

    // 6. 4-leg portfolio (< 12 sliders) keeps baseAprPct & swapToBasePct inside tier:"advanced"
    const fourLegLpIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 15, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "sup_u", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 40 } },
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "wallet", weightPct: 30 } },
        { id: "gold1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 10 } },
      ],
    }).ir!;
    const fourLegCompiled = compileStrategyIR(fourLegLpIr, makeEvidence(), { targetLocale: "vi" });
    expect(fourLegCompiled.spec.inputs.length).toBeLessThanOrEqual(12);
    expect(fourLegCompiled.spec.inputs.find((i) => i.key === "baseAprPct")?.tier).toBe("advanced");
    expect(fourLegCompiled.spec.inputs.find((i) => i.key === "swapToBasePct")?.tier).toBe("advanced");
    expect(fourLegCompiled.spec.inputs.find((i) => i.key === "supplyAprPct")?.tier).toBe("advanced");

    // 7. rehydratePatchedSpec preserves tier metadata even when an AI patch omits tier on unchanged inputs
    const strippedPatchSpec: GenUiAppSpec = {
      ...compiled.spec,
      inputs: compiled.spec.inputs.map((inp) => {
        const rest = { ...inp };
        delete rest.tier;
        return rest;
      }),
    };
    const rehydrated = rehydratePatchedSpec(strippedPatchSpec, compiled.spec);
    expect(rehydrated.inputs.map((i) => [i.key, i.tier])).toEqual(compiled.spec.inputs.map((i) => [i.key, i.tier]));
  });

  it("handles clamped AST params, multi-downstream fan-out, non-repay triggers & duplicate-protocol title disambiguation", () => {
    const parse = (raw: unknown) => validateStrategyIR(raw).ir!;

    // 1. Clamped horizonDays in loss-budget (365 -> 180) + tiny maxLossUsd ($1 -> $0 crash loss)
    const clampedLossIr = parse({
      mode: "strategy", locale: "vi", capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 365, maxLossUsd: 1, crashShockPct: -30, leverageAllowed: false, legs: [],
    });
    const lossVi = compileStrategyIR(clampedLossIr, makeEvidence(), { targetLocale: "vi" });
    const lossEn = compileStrategyIR(clampedLossIr, makeEvidence(), { targetLocale: "en" });
    expect(lossVi.replySummary).toContain("180 ngày");
    expect(lossVi.replySummary).not.toContain("365 ngày");
    expect(lossVi.replySummary).not.toContain("lỗ $0");
    expect(lossEn.replySummary).toContain("180d");
    expect(lossEn.replySummary).not.toContain("365d");

    // 2. Clamped borrow LTV (78% with 80% liqThresh -> clamped to 75%) + clamped small token principal (0.01 -> 0.1)
    const clampedBorIr = parse({
      mode: "strategy", locale: "en", capital: { amount: 0.01, denomination: "token", symbol: "SOL" },
      horizonDays: 30, leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 78, liquidationThresholdPct: 80 },
      ],
    });
    const clampedBorCompiled = compileStrategyIR(clampedBorIr, makeEvidence(), { targetLocale: "en" });
    expect(clampedBorCompiled.replySummary).toContain("75% LTV");
    expect(clampedBorCompiled.replySummary).not.toContain("78% LTV");
    expect(clampedBorCompiled.replySummary).toContain("0.1 SOL");

    // 3. Multi-downstream borrow fan-out (borrow -> 50% LP + 50% PAXG) lists BOTH downstream branches
    const fanoutIr = parse({
      mode: "strategy", locale: "en", capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30, leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "b1", sharePct: 50 } },
        { id: "g1", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "b1", sharePct: 50 } },
      ],
    });
    const fanoutEn = compileStrategyIR(fanoutIr, makeEvidence(), { targetLocale: "en" });
    const fanoutVi = compileStrategyIR(fanoutIr, makeEvidence(), { targetLocale: "vi" });
    expect(fanoutEn.replySummary).toContain("LP SOL/USDC (±15%)");
    expect(fanoutEn.replySummary).toContain("PAXG Gold");
    expect(fanoutVi.replySummary).toContain("vàng PAXG");

    // 4. Non-repay buy-dip trigger and positive rise trigger include action & sign
    const buyDipIr = parse({
      mode: "strategy", locale: "vi", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30, leverageAllowed: false,
      legs: [
        { id: "sp1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "dip1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "buy-dip", sourceLegId: "res1", targetLegId: "sp1" },
      ],
    });
    expect(compileStrategyIR(buyDipIr, makeEvidence(), { targetLocale: "vi" }).replySummary).toContain("tự động mua bắt đáy tại -20%");
    expect(compileStrategyIR(buyDipIr, makeEvidence(), { targetLocale: "en" }).replySummary).toContain("auto buy-dip at -20%");

    const riseTrigIr = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30, leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 60 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 40 } },
        { id: "tp1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: 25, direction: "rise", action: "repay", sourceLegId: "res1", targetLegId: "b1" },
      ],
    });
    expect(compileStrategyIR(riseTrigIr, makeEvidence(), { targetLocale: "en" }).replySummary).toContain("auto-repay at +25%");
    expect(compileStrategyIR(riseTrigIr, makeEvidence(), { targetLocale: "vi" }).replySummary).toContain("tự động trả nợ tại +25%");

    // 5. Duplicate-protocol & same-DEX multi-range branch disambiguation in buildDefaultTitle
    const dualSupply = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false,
      legs: [
        { id: "s1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "s2", kind: "supply", protocol: "marginfi", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
      ],
    });
    expect(buildDefaultTitle(dualSupply, "SOL", "en").title).toBe("Kamino USDC Supply + marginfi USDC Supply");
    expect(buildDefaultTitle(dualSupply, "SOL", "vi").title).toBe("Gửi USDC Kamino + Gửi USDC marginfi");

    const dualDexLp = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 50 } },
        { id: "lp2", kind: "clmm-lp", dex: "raydium", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 50 } },
      ],
    });
    expect(buildDefaultTitle(dualDexLp, "SOL", "en").title).toBe("Orca SOL/USDC LP + Raydium SOL/USDC LP");
    expect(buildDefaultTitle(dualDexLp, "SOL", "vi").title).toBe("LP SOL/USDC Orca + LP SOL/USDC Raydium");

    const dualRangeLp = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 10, upperPct: 10, funding: { source: "wallet", weightPct: 50 } },
        { id: "lp2", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 30, upperPct: 30, funding: { source: "wallet", weightPct: 50 } },
      ],
    });
    expect(buildDefaultTitle(dualRangeLp, "SOL", "en").title).toContain("±10%");
    expect(buildDefaultTitle(dualRangeLp, "SOL", "en").title).toContain("±30%");

    const btThree = parse({
      mode: "strategy", locale: "en", capital: { amount: 10_000, denomination: "usd", symbol: "USDC" }, horizonDays: 90, wantsBacktest90d: true, leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 40 } },
        { id: "s1", kind: "supply", protocol: "kamino", asset: "USDC", funding: { source: "wallet", weightPct: 40 } },
        { id: "g1", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
      ],
    });
    expect(buildDefaultTitle(btThree, "SOL", "en").title).toContain("(+1 legs)");
    expect(buildDefaultTitle(btThree, "SOL", "vi").title).toContain("(+1 nhánh)");
  });
});
