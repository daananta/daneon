import { solAuditFixture } from "./helpers/token-audit-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
} from "@/lib/genui-engine";
import { evaluateHistoricalBacktest } from "@/lib/genui/historical-backtest";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import { AgentToolRunner } from "@/lib/genui/tools";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import {
  humanizeFormulaVariableName,
  sanitizeInspectPatchSummary,
} from "@/components/genui/DynamicGenUiRenderer";
import { humanizeFallbackReason } from "@/components/workbench/right/RightAiChatPane";
import {
  resolveAggregateCoingeckoModeLabel,
  shouldAutoOpenAiSidebar,
} from "@/components/workbench/DaNeonWorkbench";
import { createInitialPaperWallet, executePaperBuy } from "@/lib/paper-wallet";
import {
  buildWalletGenUiPrompt,
  buildWalletSurgeryPrompt,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { buildStarterFallbackIR, compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import { detectStructuralInvalidAddress } from "@/lib/strategy-ir/starter-fallback";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";

const SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 150,
  priceChange24h: 1.5,
  volume24hUsd: 65_000_000,
  reserveUsd: 18_500_000,
  fdvUsd: 70_000_000_000,
  buys24h: 14_000,
  sells24h: 13_000,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 58,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const BONK_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "BonkPool111111111111111111111111111111111111",
  name: "BONK / USDC",
  baseSymbol: "BONK",
  baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  priceUsd: 0.00001885,
  reserveUsd: 4_200_000,
  volume24hUsd: 9_800_000,
  estimatedBaseApr: 95,
};

describe("Polish & Regression Suite (Live Infrastructure + StrategyIR)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("changes the Kamino danger state across the compiled liquidation price", () => {
    const ir = buildStarterFallbackIR("100 SOL Jito Kamino 60% LTV Orca LP", "en");
    const { spec } = compileStrategyIR(ir, solAuditFixture(SOL_POOL, 500).evidence);
    expect(verifyGenUiSpecMath(spec, SOL_POOL).verified).toBe(true);
    const ctx = buildGenUiMarketContext(SOL_POOL);
    const atSpot = evaluateGenUiApp(spec, {}, ctx);
    expect(atSpot.activeDangerCount).toBe(0);
    const shockPct = (atSpot.computed.borrow_kamino_liq / SOL_POOL.priceUsd - 1) * 100;
    const atLiquidation = evaluateGenUiApp(spec, { shockPct }, ctx);
    expect(atLiquidation.computed.borrow_kamino_hf).toBeCloseTo(1, 2);
    expect(atLiquidation.activeDangerCount).toBeGreaterThan(0);
    expect(atLiquidation.primaryPill?.tone).toBe("negative");
  });

  describe("Sub-cent token precision in 90d backtest", () => {
    it("preserves 4 sig figs for sub-cent BONK prices in evaluateHistoricalBacktest (never $0.00)", () => {
      const bonkCandles = [
        { t: 1700000000, d: "Day 1", c: 0.00001885, h: 0.0000192, l: 0.0000184 },
        { t: 1700086400, d: "Day 2", c: 0.00002015, h: 0.0000205, l: 0.0000191 },
        { t: 1700172800, d: "Day 3", c: 0.00001762, h: 0.0000195, l: 0.0000172 },
      ];
      const bt = evaluateHistoricalBacktest(
        {
          type: "historical-backtest",
          title: "BONK 90d Backtest",
          strategy: "clmm-lp",
          symbol: "BONK",
          defaultRangePct: 20,
          candles: bonkCandles,
        },
        { capitalUsd: 1_000, rangePct: 20, baseAprPct: 60 },
      );
      expect(bt.points[0].price).toBeCloseTo(0.00001885, 8);
      expect(bt.points[1].price).toBeCloseTo(0.00002015, 8);
      expect(bt.lowerBoundPrice).toBeGreaterThan(0);
      expect(bt.lowerBoundPrice).toBeCloseTo(0.00001885 * 0.8, 7);
      expect(bt.upperBoundPrice).toBeGreaterThan(bt.lowerBoundPrice!);
      expect(bt.upperBoundPrice).toBeCloseTo(0.00001885 * 1.2, 7);
    });
  });

  describe("EN/VI leaks, structural address guard, tool validation & paper micro-buys", () => {
    it("eliminates Vietnamese leaks in EN mode and strips slop phrases across builders", () => {
      const chain = buildStarterFallbackIR("100 SOL Jito Kamino 40% LTV Orca LP", "en");
      const { evidence } = solAuditFixture(SOL_POOL, 500);
      const shockLabel = (locale: "en" | "vi") =>
        compileStrategyIR(chain, evidence, { targetLocale: locale }).spec.inputs.find(input => input.key === "shockPct")?.label;
      expect(shockLabel("en")).toBe("SOL Price Shock (%)");
      expect(shockLabel("vi")).toBe("Biến động giá SOL (%)");

      const fallbackParsed = parseAndNormalizeGenUiAppSpec({
        inputs: [{ key: "x", label: "X", kind: "slider", min: 1, max: 10, defaultValue: 5 }],
        widgets: [{ type: "kpi-grid", items: [{ label: "V", formula: "x", format: "number" }] }],
      });
      expect(fallbackParsed?.badge).toBe("Strategy Model");
      expect(fallbackParsed?.badge).not.toContain("Dynamic Micro-App");

      const walletPortfolio: SolanaWalletPortfolio = {
        address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
        solBalance: 10,
        solPriceUsd: 150,
        totalValueUsd: 1500,
        tokenCount: 1,
        token2022Count: 0,
        holdings: [],
        rpcSource: "mainnet",
        fetchedAt: "2026-12-09T00:00:00Z",
      };
      expect(buildWalletGenUiPrompt(walletPortfolio, "en")).not.toContain("AI Micro-App");
      expect(buildWalletGenUiPrompt(walletPortfolio, "vi")).not.toContain("AI Micro-App");
      expect(buildWalletSurgeryPrompt(walletPortfolio.address, "toly.sol", "vi")).not.toContain("ví thật");
      expect(buildWalletSurgeryPrompt(walletPortfolio.address, "toly.sol", "en")).not.toContain("Wallet Surgery");

      const report: WalletSurgeryReport = {
        address: walletPortfolio.address,
        label: "toly.sol",
        source: "mainnet-rpc",
        rpcSource: "mainnet",
        totalValueUsd: 5000,
        riskyBeforeUsd: 4000,
        goldBeforeUsd: 500,
        stableBeforeUsd: 500,
        riskySharePct: 80,
        tokenCount: 3,
        token2022Count: 0,
        redFlagCount: 0,
        topRiskSymbol: "SOL",
        topRiskSharePct: 80,
        maxExitSlippagePct: 0.1,
        auditedHoldings: [],
        fetchedAt: "2026-12-09T00:00:00Z",
        solCandles90d: [],
        goldCandles90d: [],
      };
      const enRebal = buildWalletSurgerySpec({ report, isVi: false });
      const viRebal = buildWalletSurgerySpec({ report, isVi: true });
      expect(enRebal.badge).toBe("Wallet Rebalance · toly.sol");
      expect(viRebal.badge).toBe("Tái cân bằng Ví · toly.sol");

      // execution-flow titleEn has no Vietnamese "Quy trình" when title & badge are omitted
      const ir = validateStrategyIR({
        mode: "token-audit",
        locale: "en",
        capital: { amount: 500, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        shockRange: { minPct: -30, maxPct: 50 },
        wantsBacktest90d: false,
        leverageAllowed: false,
        legs: [{ id: "spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
      }).ir!;
      const compiled = compileStrategyIR(ir, solAuditFixture(SOL_POOL, 500).evidence);
      const flowNoTitle = buildExecutionFlowFromGenUi({
        genUiNode: {
          id: "n1",
          kind: "genui-app",
          title: "",
          poolAddress: SOL_POOL.address,
          collapsed: false,
          params: DEFAULT_NODE_PARAMS,
          genUiApp: { ...compiled.spec, badge: "" },
        },
        pool: SOL_POOL,
        isVi: false,
      });
      expect(flowNoTitle.titleEn).toBe("SOL Execution Flow");
      expect(flowNoTitle.titleEn).not.toContain("Quy trình");

      // Structural EVM & invalid address guard (0 regex)
      expect(detectStructuralInvalidAddress("Check 0x1234567890abcdef1234567890abcdef12345678")).toBe("evm-address");
      expect(detectStructuralInvalidAddress("check bonk_solana_pool")).toBeNull();
    });

    it("avoids CoinGecko Pro label without API key", async () => {
      const prevCgKey = process.env.COINGECKO_API_KEY;
      delete process.env.COINGECKO_API_KEY;
      try {
        const runner = new AgentToolRunner(undefined, "test_pubkeys", "en");
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
          new Response(JSON.stringify({ data: [], included: [] }), { status: 200 }),
        );
        await runner.searchCoinGeckoPools({ query: "SOL" });
        expect(runner.trace[0].label).not.toContain("CoinGecko Pro");
        expect(runner.trace[0].label).toContain("CoinGecko");
      } finally {
        if (prevCgKey !== undefined) process.env.COINGECKO_API_KEY = prevCgKey;
      }
    });

    it("preserves sub-cent costBasisUsd & avgEntryPriceUsd on micro-buys in paper-wallet", () => {
      const initial = createInitialPaperWallet();
      const buyRes = executePaperBuy(initial, {
        mint: BONK_POOL.baseMint,
        symbol: "BONK",
        poolAddress: BONK_POOL.address,
        decimals: 5,
        usdcSpent: 0.00004,
        tokenReceived: 2.122,
      });
      expect(buyRes.ok).toBe(true);
      const pos = buyRes.state.positions[BONK_POOL.baseMint];
      expect(pos).toBeDefined();
      expect(pos.costBasisUsd).toBeGreaterThan(0);
      expect(pos.costBasisUsd).toBeCloseTo(0.00004, 8);
      expect(pos.avgEntryPriceUsd).toBeGreaterThan(0);
      expect(pos.avgEntryPriceUsd).toBeCloseTo(0.00004 / 2.122, 8);
    });
  });

  describe("Track A — UI/UX Polish Regressions", () => {
    it("P0-1: defaults cold start to EN, opens Assistant on wide desktop >1366px (closed <=1366px unless saved open), and prevents parallel pool preset fallback overwrite", () => {
      const i18nSource = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/i18n.tsx"),
        "utf8",
      );
      const layoutSource = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/layout.tsx"),
        "utf8",
      );
      expect(i18nSource).toContain('useState<Locale>("en")');
      expect(layoutSource).toContain('<html lang="en"');

      expect(shouldAutoOpenAiSidebar(1440, null)).toBe(true);
      expect(shouldAutoOpenAiSidebar(1366, null)).toBe(false);
      expect(shouldAutoOpenAiSidebar(1280, null)).toBe(false);
      expect(shouldAutoOpenAiSidebar(1024, null)).toBe(false);
      expect(shouldAutoOpenAiSidebar(1280, "open")).toBe(true);
      expect(shouldAutoOpenAiSidebar(1280, "closed")).toBe(false);
      expect(shouldAutoOpenAiSidebar(768, null)).toBe(false);
      expect(shouldAutoOpenAiSidebar(768, "open")).toBe(false);

      const presetStates = new Map<
        "top-solana" | "rwa" | "meme",
        { isFallback: boolean; label: "CoinGecko Pro" | "CoinGecko API" | "Offline snapshot" }
      >([
        ["rwa", { isFallback: true, label: "Offline snapshot" }],
        ["top-solana", { isFallback: false, label: "CoinGecko Pro" }],
        ["meme", { isFallback: false, label: "CoinGecko API" }],
      ]);
      expect(resolveAggregateCoingeckoModeLabel(presetStates)).toBe("Offline snapshot");

      presetStates.set("rwa", { isFallback: false, label: "CoinGecko Pro" });
      expect(resolveAggregateCoingeckoModeLabel(presetStates)).toBe("CoinGecko Pro");
    });

    it("P0-2: Starter #3 (toly.sol) Wallet Surgery passes mathAudit in both VI and EN", () => {
      const tolyReport: WalletSurgeryReport = {
        address: "toly111111111111111111111111111111111111111",
        label: "toly.sol",
        source: "mainnet-rpc",
        rpcSource: "mainnet",
        balanceSlot: 5345,
        totalValueUsd: 120_000,
        riskyBeforeUsd: 100_000,
        goldBeforeUsd: 0,
        stableBeforeUsd: 20_000,
        riskySharePct: 83.3,
        topRiskSymbol: "SOL",
        topRiskSharePct: 75,
        tokenCount: 5,
        redFlagCount: 1,
        token2022Count: 1,
        maxExitSlippagePct: 0.45,
        auditedHoldings: [
          {
            symbol: "SOL",
            name: "Solana",
            mint: SOL_POOL.baseMint,
            amount: 600,
            valueUsd: 90_000,
            weightPct: 75,
            bucket: "risky",
            tokenProgram: "native-sol",
            hasPermanentDelegate: false,
            mintAuthorityActive: false,
            freezeAuthorityActive: false,
            transferFeeBps: 0,
            exitSlippagePct: 0.15,
            riskLevel: "ok",
            flagsVi: [],
            flagsEn: [],
          },
          {
            symbol: "USDC",
            name: "USD Coin",
            mint: SOL_POOL.quoteMint,
            amount: 20_000,
            valueUsd: 20_000,
            weightPct: 16.7,
            bucket: "stable",
            tokenProgram: "spl-token",
            hasPermanentDelegate: false,
            mintAuthorityActive: false,
            freezeAuthorityActive: false,
            transferFeeBps: 0,
            exitSlippagePct: 0,
            riskLevel: "ok",
            flagsVi: [],
            flagsEn: [],
          },
        ],
        ohlcvSource: "coingecko-pro",
        solCandles90d: [
          { t: 1, d: "D1", c: 140 },
          { t: 2, d: "D2", c: 145 },
          { t: 3, d: "D3", c: 150 },
        ],
        goldCandles90d: [
          { t: 1, c: 2_600 },
          { t: 2, c: 2_620 },
          { t: 3, c: 2_650 },
        ],
        fetchedAt: new Date().toISOString(),
      };

      for (const isVi of [true, false]) {
        const spec = buildWalletSurgerySpec({
          report: tolyReport,
          pool: SOL_POOL,
          isVi,
        });
        expect(spec.widgets.find(w => w.type === "holdings-audit")).toMatchObject({
          balance: { source: "mainnet-rpc", slot: 5345, observedAt: Date.parse(tolyReport.fetchedAt) },
        });
        expect(spec.mathAudit?.verified).toBe(true);
        expect(spec.executionSteps?.some((s) => s.protocol === "jupiter")).toBe(true);
      }
    });

    it("P0-7, P1-5, P1-9, P1-10, P1-11: anti-AI-slop, toast obsidian, graph pills & Safety X-Ray", () => {
      expect(sanitizeInspectPatchSummary("Updated via AI AST", false)).toBe("Updated");
      expect(sanitizeInspectPatchSummary("Đã cập nhật bằng AI AST", true)).toBe("Đã cập nhật");

      expect(humanizeFormulaVariableName("balCrashLossUsd", undefined, "en")).toBe(
        "Balanced Crash Loss ($)",
      );
      expect(humanizeFormulaVariableName("effLpAllocPct", undefined, "en")).toBe(
        "Effective LP Alloc (%)",
      );

      for (const reason of [
        "math_audit_failed",
        "semantic_mismatch",
        "llm_unavailable",
        "truncated",
      ]) {
        const en = humanizeFallbackReason(reason, "en") ?? "";
        const vi = humanizeFallbackReason(reason, "vi") ?? "";
        expect(en.toLowerCase()).not.toContain("fallback model");
        expect(vi.toLowerCase()).not.toContain("mô hình dự phòng");
      }

      const providersSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/Providers.tsx"),
        "utf8",
      );
      expect(providersSrc).toContain('position="top-center"');
      expect(providersSrc).toContain("offset={{ top: 44 }}");
      expect(providersSrc).not.toContain("richColors");

      const compareSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/panels/compare/ComparePanel.tsx"),
        "utf8",
      );
      expect(compareSrc).toContain("isStale={isFallbackSource}");
      expect(compareSrc).toContain("Offline Snapshot");

      const graphSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/execution/StrategyFlowGraph.tsx"),
        "utf8",
      );
      expect(graphSrc).toContain('fill="#1c1f26"');
      expect(graphSrc).toContain('"#3b404c"');

      const quantSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/panels/quant/QuantPanel.tsx"),
        "utf8",
      );
      expect(quantSrc).toContain("Legacy panel retired");
      expect(quantSrc).toContain("Bảng này đã ngừng hoạt động");
      expect(quantSrc).not.toContain("/api/");
    });
  });
});
