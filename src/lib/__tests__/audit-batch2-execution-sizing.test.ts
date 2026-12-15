import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import { demoTokenQuantity, pinDemoPlan } from "../demo/run";
import { settleDemoStep, type DemoOrder } from "../demo/settle";
import {
  buildExecutionFlowFromGenUi,
  computePipelineDemoFundingCheck,
  resolveLiveStepMetrics,
  type ExecutionStepSpec,
} from "../execution-flow";
import { buildGenUiMarketContext, evaluateGenUiApp } from "../genui-engine";
import { buildWalletSurgerySpec } from "../genui/presets/wallet-surgery";
import type { GatheredEvidence } from "../genui/types";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import {
  createInitialPaperWallet,
  depositDemoSol,
  executePaperBuy,
  type PaperWalletState,
} from "../paper-wallet";
import {
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
  verifiedDemoSwap,
  type ProtocolSimulateResponse,
} from "../protocol-simulate";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "../solana-assets";
import { buildDemoWalletPortfolioSnapshot } from "../solana-wallet-client";
import type { WalletSurgeryReport } from "../solana-wallet-surgery";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { executionIssue } from "../strategy-ir/execution-availability";
import { validateStrategyIR } from "../strategy-ir/validator";
import {
  applyStepUpdateToStrategyRun,
  buildInitialStrategyRun,
  type StrategyRunRecord,
} from "../strategy-runs";
import type { SolanaPool } from "../types";
import { walletLedger } from "../wallet-ledger";
import { PAXG_POOL, SOL_POOL, WIF_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const NOW = Date.now();
const TS = new Date(NOW).toISOString();

function freshPool(pool: SolanaPool, overrides: Partial<SolanaPool> = {}): SolanaPool {
  return {
    ...pool,
    observation: { source: "coingecko-pro", observedAt: NOW },
    ...overrides,
  };
}

function makeOrder(
  wallet: PaperWalletState,
  step: ExecutionStepSpec,
  inAmountUi: number,
  outAmountUi: number,
  run: StrategyRunRecord | null = null,
  tokenQtyOverride?: number,
): DemoOrder {
  if (step.protocol === "solana-audit" || step.protocol === "reserve") {
    throw new Error("Non-settlement step");
  }
  const program = PROTOCOL_PROGRAM_IDS[step.protocol];
  const sim: ProtocolSimulateResponse = {
    ok: true,
    protocol: step.protocol,
    protocolLabel: program.label,
    slot: 100,
    unitsConsumed: 500,
    priceImpactPct: 0.05,
    inputMint: step.inputMint,
    outputMint: step.outputMint,
    inputDecimals: KNOWN_MINT_DECIMALS[step.inputMint] ?? wallet.positions[step.inputMint]?.decimals ?? 6,
    outputDecimals: KNOWN_MINT_DECIMALS[step.outputMint] ?? 6,
    inAmountUi,
    outAmountUi,
    outSymbol: step.outputSymbol,
    simulationMode: "public-dry-run",
    simulatedSigner: PUBLIC_DRY_RUN_SIGNER,
    verificationScope: "bpf-tx-simulation",
    programIdsInvoked: [program.programId],
    programsInvoked: [program.label],
    routeLabels: [program.label],
    logs: [],
    verifiedProgramId: program.programId,
    verifiedProgramName: program.label,
    summaryVi: "",
    summaryEn: "",
    warningVi: null,
    warningEn: null,
    deepLinkUrl: "",
    deepLinkLabel: "",
    solscanUrl: "",
    latencyMs: 1,
    rpcEndpointLabel: "test",
  };
  return {
    wallet,
    step,
    sim,
    amountUsd: step.amountUsd,
    tokenQty:
      tokenQtyOverride !== undefined
        ? tokenQtyOverride
        : demoTokenQuantity(step, step, run),
    run,
    runId: run?.id ?? "run_batch2",
    timestamp: TS,
    spotPool: step.poolAddress ?? "",
  };
}

function makeRun(steps: ExecutionStepSpec[], id = "run_batch2"): StrategyRunRecord {
  return buildInitialStrategyRun({
    id,
    executionMode: "step-by-step",
    tradingMode: "demo",
    entryPriceUsd: 100,
    nowIso: TS,
    resolvedAmounts: {},
    config: {
      steps,
      titleVi: "Batch 2",
      titleEn: "Batch 2",
      baseSymbol: "SOL",
      baseMint: SOL_MINT,
      poolAddress: SOL_POOL.address,
    },
  });
}

describe("Audit Batch 2 — B05: Token-denominated USDC capital separates raw quantity from USD valuation", () => {
  it.each([1.004, 0.99864])(
    "preserves exact 1000 USDC raw quantity across compile, flow, verify and settle when USDC = $%s",
    (usdcPriceUsd) => {
      const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: usdcPriceUsd });
      const { evidence } = solAuditFixture(sol, 1000, NOW);
      const { ir } = validateStrategyIR({
        mode: "token-audit",
        locale: "en",
        horizonDays: 30,
        leverageAllowed: false,
        capital: { amount: 1000, symbol: "USDC", denomination: "token" },
        legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
      });
      expect(ir).toBeTruthy();
      const { spec } = compileStrategyIR(ir!, evidence, { now: NOW });
      expect(executionIssue(spec, sol, NOW)).toBeUndefined();

      const node = {
        id: "node_b05",
        title: "Audit SOL",
        kind: "genui-app" as const,
        poolAddress: sol.address,
        collapsed: false,
        params: { ...DEFAULT_NODE_PARAMS },
        genUiApp: spec,
      };
      const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });
      const auditStep = flow.steps.find((s) => s.protocol === "solana-audit")!;
      const buyStep = flow.steps.find((s) => s.protocol === "jupiter")!;

      // Raw USDC quantity must stay exactly 1000 while USD valuation reflects quotePriceUsd
      expect(auditStep.tokenAmountUi).toBe(1000);
      expect(buyStep.tokenAmountUi).toBe(1000);
      expect(buyStep.amountUsd).toBeCloseTo(1000 * usdcPriceUsd, 6);

      const liveBuy = resolveLiveStepMetrics(buyStep, node, sol);
      expect(liveBuy.tokenAmountUi).toBe(1000);

      // Wallet with exact 1000 USDC must NOT show a shortfall when USDC = 1.004
      const exactWallet = { ...createInitialPaperWallet(), usdcBalance: 1000 };
      const funding = computePipelineDemoFundingCheck(
        flow.steps.map((step) => ({ step, live: resolveLiveStepMetrics(step, node, sol) })),
        exactWallet,
        sol.priceUsd,
      );
      expect(funding.hasShortfall).toBe(false);
      expect(funding.requiredUsdc).toBe(1000);

      // verifiedDemoSwap & settleDemoStep must accept 1000 USDC inAmountUi and debit exact 1000 USDC
      const wallet2000 = { ...createInitialPaperWallet(), usdcBalance: 2000 };
      const order = makeOrder(wallet2000, buyStep, 1000, 10.04);
      expect(order.tokenQty).toBe(1000);
      expect(
        verifiedDemoSwap(order.sim, {
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          sell: false,
          amountUsd: buyStep.amountUsd,
          tokenQty: order.tokenQty,
        }),
      ).not.toBeNull();
      const settled = settleDemoStep(order);
      expect(settled.ok).toBe(true);
      if (settled.ok) {
        expect(settled.wallet.usdcBalance).toBe(1000);
      }
    },
  );
});

describe("Audit Batch 2 — B06: Preserve full mint precision through evaluate, live metrics, and pinDemoPlan", () => {
  it("does not round 100.125 USDC token-audit to 100.13", () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const { evidence } = solAuditFixture(sol, 100.125, NOW);
    const { ir } = validateStrategyIR({
      mode: "token-audit",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 100.125, symbol: "USDC", denomination: "usd" },
      legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence, { now: NOW });
    const evaluated = evaluateGenUiApp(spec, {}, buildGenUiMarketContext(sol));
    expect(evaluated.executionSteps[0].amountUsd).toBe(100.125);

    const node = {
      id: "node_b06_usdc",
      title: "Audit 100.125",
      kind: "genui-app" as const,
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });
    expect(flow.steps[0].amountUsd).toBe(100.125);
    expect(flow.steps[1].amountUsd).toBe(100.125);

    const liveBuy = resolveLiveStepMetrics(flow.steps[1], node, sol);
    expect(liveBuy.amountUsd).toBe(100.125);

    const pinned = pinDemoPlan(
      flow.steps.map((step) => ({ step, live: resolveLiveStepMetrics(step, node, sol) })),
      1,
      createInitialPaperWallet(),
    );
    expect(pinned[0].sizing.amountUsd).toBe(100.125);
    expect(pinned[1].sizing.amountUsd).toBe(100.125);
  });

  it("does not round 0.123456789 SOL stake to 0.1235 or flag shortfall on exact-balance wallet", () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const evidence: GatheredEvidence = {
      pools: [sol],
      primaryPool: sol,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 0.123456789, symbol: "SOL", denomination: "token" },
      legs: [
        {
          id: "stake",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    });
    const { spec } = compileStrategyIR(ir!, evidence, { now: NOW });
    const evaluated = evaluateGenUiApp(spec, {}, buildGenUiMarketContext(sol));
    expect(evaluated.executionSteps[0].tokenAmountUi).toBe(0.123456789);

    const node = {
      id: "node_b06_sol",
      title: "Stake 0.123456789 SOL",
      kind: "genui-app" as const,
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });
    const stakeStep = flow.steps.find((s) => s.protocol === "jito")!;
    expect(stakeStep.tokenAmountUi).toBe(0.123456789);

    const liveStake = resolveLiveStepMetrics(stakeStep, node, sol);
    expect(liveStake.tokenAmountUi).toBe(0.123456789);

    const exactSolWallet = depositDemoSol(createInitialPaperWallet(), 0.123456789, sol);
    const pinned = pinDemoPlan(
      flow.steps.map((step) => ({ step, live: resolveLiveStepMetrics(step, node, sol) })),
      1,
      exactSolWallet,
    );
    const pinnedStake = pinned.find((p) => p.id === stakeStep.id)!;
    expect(pinnedStake.sizing.tokenAmountUi).toBe(0.123456789);

    const funding = computePipelineDemoFundingCheck(
      flow.steps.map((step, i) => ({
        step,
        live: { ...resolveLiveStepMetrics(step, node, sol), ...pinned[i].sizing },
      })),
      exactSolWallet,
      sol.priceUsd,
    );
    expect(funding.hasShortfall).toBe(false);
    expect(funding.shortfallUsd).toBe(0);
    expect(funding.tokenShortfalls).toEqual([]);
  });
});

describe("Audit Batch 2 — B07: Token-to-token swaps carry exact input quantity from wallet capital or prior receipt", () => {
  const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
  const wif = freshPool(WIF_POOL, { priceUsd: 2, quotePriceUsd: 1 });
  const evidence: GatheredEvidence = {
    pools: [sol, wif],
    primaryPool: wif,
    risk: null,
    jupiter: null,
    volatility: null,
  };

  it("compiles wallet-funded 2 SOL -> WIF with exact tokenAmountUi = 2 and settles through compiler -> flow -> settle", () => {
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 2, symbol: "SOL", denomination: "token" },
      legs: [{ id: "wif", kind: "spot", asset: "WIF", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence, { now: NOW });
    const node = {
      id: "node_b07_wallet",
      title: "SOL to WIF",
      kind: "genui-app" as const,
      poolAddress: wif.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: wif, allPools: [sol, wif], isVi: false });
    const swapStep = flow.steps.find((s) => s.protocol === "jupiter")!;
    expect(swapStep.inputMint).toBe(SOL_MINT);
    expect(swapStep.outputMint).toBe(wif.baseMint);
    expect(swapStep.tokenAmountUi).toBe(2);

    const wallet = depositDemoSol(createInitialPaperWallet(), 2, sol);
    const live = resolveLiveStepMetrics(swapStep, node, wif);
    expect(live.tokenAmountUi).toBe(2);

    const qty = demoTokenQuantity(swapStep, live, null);
    expect(qty).toBe(2);

    const settled = settleDemoStep(makeOrder(wallet, swapStep, 2, 100, null, qty));
    expect(settled.ok).toBe(true);
    if (settled.ok) {
      expect(settled.wallet.positions[SOL_MINT]).toBeUndefined();
      expect(settled.wallet.positions[wif.baseMint]?.amount).toBe(100);
    }
  });

  it("propagates exact received SOL from prior USDC -> SOL buy to downstream 100% SOL -> WIF swap", () => {
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 1000, symbol: "USDC", denomination: "usd" },
      legs: [
        { id: "buy_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "swap_wif", kind: "spot", asset: "WIF", funding: { source: "leg", legId: "buy_sol", sharePct: 100 } },
      ],
    });
    const { spec } = compileStrategyIR(ir!, { ...evidence, primaryPool: sol }, { now: NOW });
    const node = {
      id: "node_b07_chain",
      title: "USDC -> SOL -> WIF",
      kind: "genui-app" as const,
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol, wif], isVi: false });
    const buyStep = flow.steps.find((s) => s.id === "step_buy_sol")!;
    const swapWifStep = flow.steps.find((s) => s.id === "step_swap_wif")!;

    let run = makeRun(flow.steps);
    const buyOrder = makeOrder(createInitialPaperWallet(), buyStep, 1000, 9.95, run);
    const buyRes = settleDemoStep(buyOrder);
    expect(buyRes.ok).toBe(true);
    if (!buyRes.ok) return;
    run = applyStepUpdateToStrategyRun(run, buyStep.id, {
      state: "executed",
      amountUsd: buyRes.bookedUsd,
      demoReceipt: buyRes.receipt,
    }, { nowIso: TS });

    const wifQty = demoTokenQuantity(swapWifStep, resolveLiveStepMetrics(swapWifStep, node, sol), run);
    expect(wifQty).toBe(9.95);

    const wifRes = settleDemoStep(makeOrder(buyRes.wallet, swapWifStep, 9.95, 497.5, run, wifQty));
    expect(wifRes.ok).toBe(true);
    if (wifRes.ok) {
      expect(wifRes.wallet.positions[SOL_MINT]).toBeUndefined();
      expect(wifRes.wallet.positions[wif.baseMint]?.amount).toBe(497.5);
    }

    // Also verify partial share (60% / 40% split) consumes exact unconsumed receipt without overspend
    const partialA = { ...swapWifStep, id: "step_swap_wif_a", amountUsd: 600 };
    const partialB = { ...swapWifStep, id: "step_swap_wif_b", amountUsd: 400 };
    const qtyA = demoTokenQuantity(partialA, { amountUsd: 600 }, run);
    expect(qtyA).toBe(5.97);
    const resA = settleDemoStep(makeOrder(buyRes.wallet, partialA, 5.97, 298.5, run, qtyA));
    expect(resA.ok).toBe(true);
    if (!resA.ok) return;
    const runAfterA = applyStepUpdateToStrategyRun(
      {
        ...run,
        steps: [
          ...run.steps,
          {
            stepId: partialA.id,
            stepNumber: 4,
            protocol: "jupiter",
            titleVi: "A",
            titleEn: "A",
            amountUsd: 600,
            inputSymbol: "SOL",
            outputSymbol: "WIF",
            state: "pending",
            updatedAt: TS,
          },
        ],
      },
      partialA.id,
      { state: "executed", amountUsd: resA.bookedUsd, demoReceipt: resA.receipt },
      { nowIso: TS },
    );
    const qtyB = demoTokenQuantity(partialB, { amountUsd: 400 }, runAfterA);
    expect(qtyB).toBe(3.98);
  });
});

describe("Audit Batch 2 — B08: Jito stake uses exact spendable SOL from prior Jupiter buy receipt", () => {
  it("resolves 9.99 SOL from Jupiter fill instead of estimated 10 SOL and never dips into spare wallet SOL", () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const evidence: GatheredEvidence = {
      pools: [sol],
      primaryPool: sol,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 1000, symbol: "USDC", denomination: "usd" },
      legs: [
        {
          id: "stake",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    });
    const { spec } = compileStrategyIR(ir!, evidence, { now: NOW });
    const node = {
      id: "node_b08",
      title: "Buy & Stake SOL",
      kind: "genui-app" as const,
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });
    const buyStep = flow.steps.find((s) => s.protocol === "jupiter")!;
    const stakeStep = flow.steps.find((s) => s.protocol === "jito")!;

    // Wallet has 1000 USDC AND 5 spare SOL — Jito stake must ONLY use the 9.99 SOL from buyStep
    const walletWithSpare = depositDemoSol(createInitialPaperWallet(), 5, sol);
    let run = makeRun(flow.steps);
    const buyRes = settleDemoStep(makeOrder(walletWithSpare, buyStep, 1000, 9.99, run));
    expect(buyRes.ok).toBe(true);
    if (!buyRes.ok) return;
    run = applyStepUpdateToStrategyRun(run, buyStep.id, {
      state: "executed",
      amountUsd: buyRes.bookedUsd,
      demoReceipt: buyRes.receipt,
    }, { nowIso: TS });

    const stakeQty = demoTokenQuantity(stakeStep, resolveLiveStepMetrics(stakeStep, node, sol), run);
    expect(stakeQty).toBe(9.99);

    const stakeRes = settleDemoStep(makeOrder(buyRes.wallet, stakeStep, 9.99, 8.5, run, stakeQty));
    expect(stakeRes.ok).toBe(true);
    if (stakeRes.ok) {
      expect(stakeRes.wallet.positions[SOL_MINT]?.amount).toBe(5); // Spare SOL untouched!
      expect(stakeRes.wallet.positions[JITOSOL_MINT]?.amount).toBe(8.5);
      expect(stakeRes.receipt.consumed).toEqual([{ stepId: buyStep.id, mint: SOL_MINT, quantity: 9.99 }]);
    }
  });
});

describe("Audit Batch 2 — B09: Stale Wallet Surgery plan is blocked once Demo wallet becomes readOnly", () => {
  function makeWalletSurgeryPlan() {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const paxg = freshPool(PAXG_POOL, { priceUsd: 3000, quotePriceUsd: 1 });
    const holding = {
      mint: USDC_MINT,
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      amount: 1000,
      priceUsd: 1,
      valueUsd: 1000,
      tokenProgram: "spl-token" as const,
    };
    const portfolio = {
      address: "DemoWallet1111111111111111111111111111111111",
      solBalance: 0,
      solPriceUsd: 100,
      totalValueUsd: 1000,
      tokenCount: 1,
      token2022Count: 0,
      rpcSource: "demo-paper-wallet",
      fetchedAt: TS,
      holdings: [holding],
      defiPositions: [],
    };
    const report: WalletSurgeryReport = {
      ...portfolio,
      label: "Demo",
      source: "demo-wallet",
      ledger: walletLedger(portfolio),
      riskyBeforeUsd: 0,
      goldBeforeUsd: 0,
      stableBeforeUsd: 1000,
      riskySharePct: 0,
      topRiskSharePct: 0,
      topRiskSymbol: "",
      redFlagCount: 0,
      maxExitSlippagePct: null,
      solCandles90d: [],
      goldCandles90d: [],
      auditedHoldings: [
        {
          ...holding,
          bucket: "stable",
          weightPct: 100,
          hasPermanentDelegate: false,
          mintAuthorityActive: false,
          freezeAuthorityActive: false,
          transferFeeBps: 0,
          exitSlippagePct: null,
          riskLevel: "ok",
          flagsVi: [],
          flagsEn: [],
        },
      ],
    };
    const spec = buildWalletSurgerySpec({
      report,
      pool: sol,
      rebalanceTargetPool: sol,
      solPool: sol,
      paxgPool: paxg,
      isVi: false,
    });
    return { spec, sol, paxg };
  }

  it("blocks executionIssue and settleDemoStep for walletExecution once Kamino supply makes walletLedger.readOnly true, while allowing ordinary DeFi steps", () => {
    const { spec, sol, paxg } = makeWalletSurgeryPlan();
    expect(executionIssue(spec, sol, NOW)).toBeUndefined();

    // Another run supplies 100 USDC into Kamino
    const supplyStep: ExecutionStepSpec = {
      id: "step_supply_kamino",
      stepNumber: 1,
      protocol: "kamino",
      actionKind: "kamino-supply",
      amountUsd: 100,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: USDC_MINT,
      outputSymbol: "kUSDC",
      titleVi: "Gửi USDC",
      titleEn: "Supply USDC",
      subtitleVi: "",
      subtitleEn: "",
      deepLinkUrl: "",
      deepLinkLabel: "",
    };
    const supplied = settleDemoStep(makeOrder(createInitialPaperWallet(), supplyStep, 100, 100));
    expect(supplied.ok).toBe(true);
    if (!supplied.ok) return;

    const encumberedWallet = supplied.wallet;
    expect(Boolean(encumberedWallet.readOnly)).toBe(false);
    expect(encumberedWallet.usdcBalance).toBe(900);
    const liveLedger = walletLedger(buildDemoWalletPortfolioSnapshot(encumberedWallet, [sol, paxg]));
    expect(liveLedger.readOnly).toBe(true);

    // 1. executionIssue must block walletExecution when walletReadOnly is true
    expect(executionIssue(spec, sol, NOW, { walletReadOnly: liveLedger.readOnly })).toBe("funding");

    // 2. settleDemoStep must reject Wallet Surgery rebalance step on encumbered wallet
    const node = {
      id: "node_rebal",
      title: "Rebalance",
      kind: "genui-app" as const,
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol, paxg], isVi: false });
    const rebalBuySol = flow.steps.find((s) => s.id === "step_rebal_buy_sol")!;
    const rebalAttempt = settleDemoStep(makeOrder(encumberedWallet, rebalBuySol, 210, 2.1));
    expect(rebalAttempt.ok).toBe(false);

    // 3. Ordinary DeFi steps of another run must STILL succeed on the same wallet
    const normalBuy: ExecutionStepSpec = {
      id: "step_normal_buy",
      stepNumber: 1,
      protocol: "jupiter",
      actionKind: "buy",
      amountUsd: 100,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: SOL_MINT,
      outputSymbol: "SOL",
      titleVi: "Mua SOL",
      titleEn: "Buy SOL",
      subtitleVi: "",
      subtitleEn: "",
      deepLinkUrl: "",
      deepLinkLabel: "",
    };
    const normalRes = settleDemoStep(makeOrder(encumberedWallet, normalBuy, 100, 1));
    expect(normalRes.ok).toBe(true);
    if (normalRes.ok) {
      expect(normalRes.wallet.usdcBalance).toBe(800);
    }

    // 4. executePaperBuy spot-only wallet stays unaffected
    const spotOnlyWallet = executePaperBuy(createInitialPaperWallet(), {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 100,
      tokenReceived: 1,
    }).state;
    expect(walletLedger(buildDemoWalletPortfolioSnapshot(spotOnlyWallet, [sol, paxg])).readOnly).toBe(false);
  });
});
