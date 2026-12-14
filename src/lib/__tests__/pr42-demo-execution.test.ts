import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import { demoTokenQuantity, pinDemoPlan } from "../demo/run";
import { settleDemoStep, type DemoOrder } from "../demo/settle";
import { buildExecutionFlowFromGenUi, type ExecutionStepSpec } from "../execution-flow";
import { buildWalletSurgerySpec } from "../genui/presets/wallet-surgery";
import { isTrustedPoolForBaseSymbol } from "../genui/tools";
import type { GatheredEvidence } from "../genui/types";
import { readIntent } from "../harness/intent";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { createInitialPaperWallet, depositDemoSol, executePaperBuy, type PaperWalletState } from "../paper-wallet";
import { computeClmmDepositPreview, JITOSOL_MINT, PROTOCOL_PROGRAM_IDS, type ProtocolSimulateResponse } from "../protocol-simulate";
import { KNOWN_MINT_DECIMALS, MSOL_MINT, SOL_MINT, USDC_MINT } from "../solana-assets";
import type { WalletSurgeryReport } from "../solana-wallet-surgery";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { executionIssue } from "../strategy-ir/execution-availability";
import { resolveMintFromEvidence } from "../strategy-ir/plan-helpers";
import { validateStrategyIR } from "../strategy-ir/validator";
import { applyStepUpdateToStrategyRun, buildInitialStrategyRun, type StrategyRunRecord } from "../strategy-runs";
import type { SolanaPool } from "../types";
import { walletLedger } from "../wallet-ledger";
import { PAXG_POOL, SOL_POOL, WIF_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const timestamp = new Date().toISOString();
const sol = { ...SOL_POOL, priceUsd: 100, quotePriceUsd: 1 };
const funding = { source: "wallet", weightPct: 100 };
const usdc = { amount: 1_000, denomination: "usd", symbol: "USDC" };

function compile(legs: unknown[], evidence: GatheredEvidence, mode = "strategy", locale = "en") {
  const validated = validateStrategyIR({ mode, locale, capital: usdc, horizonDays: 30, leverageAllowed: true, legs });
  if (!validated.ir) throw new Error(validated.errors.join(", "));
  const { spec, primary } = compileStrategyIR(validated.ir, evidence);
  expect(spec.mathAudit?.verified).toBe(true);
  return { spec, primary };
}

function market(...pools: SolanaPool[]): GatheredEvidence {
  return { pools, primaryPool: pools[0], risk: null, jupiter: null, volatility: null };
}

function step(overrides: Partial<ExecutionStepSpec>): ExecutionStepSpec {
  return {
    id: "prep", stepNumber: 1, protocol: "jupiter", actionKind: "buy", amountUsd: 475.58,
    inputMint: USDC_MINT, inputSymbol: "USDC", outputMint: SOL_MINT, outputSymbol: "SOL",
    titleVi: "Mua", titleEn: "Buy", subtitleVi: "", subtitleEn: "", deepLinkUrl: "", deepLinkLabel: "",
    ...overrides,
  };
}

function runFor(steps: ExecutionStepSpec[], id = "demo") {
  return buildInitialStrategyRun({
    id, executionMode: "batch", tradingMode: "demo", entryPriceUsd: sol.priceUsd, nowIso: timestamp, resolvedAmounts: {},
    config: { steps, titleVi: "Demo", titleEn: "Demo", baseSymbol: "SOL", baseMint: SOL_MINT, poolAddress: sol.address },
  });
}

// Simulated program responses only. Wallet transitions and run receipts use the real Demo ledger.
function order(wallet: PaperWalletState, step: ExecutionStepSpec, inAmountUi: number, outAmountUi: number,
  run: StrategyRunRecord | null = null): DemoOrder {
  if (step.protocol === "solana-audit" || step.protocol === "reserve") throw new Error("No settlement for local steps");
  const program = PROTOCOL_PROGRAM_IDS[step.protocol];
  const sim: ProtocolSimulateResponse = {
    ok: true, protocol: step.protocol, protocolLabel: program.label, slot: 12, unitsConsumed: 300, priceImpactPct: null,
    inputMint: step.inputMint, outputMint: step.outputMint, inputDecimals: KNOWN_MINT_DECIMALS[step.inputMint],
    outputDecimals: KNOWN_MINT_DECIMALS[step.outputMint], inAmountUi, outAmountUi, outSymbol: step.outputSymbol,
    simulationMode: "public-dry-run", simulatedSigner: PUBLIC_DRY_RUN_SIGNER, verificationScope: "bpf-tx-simulation",
    programIdsInvoked: [program.programId], programsInvoked: [], routeLabels: [program.label], logs: [],
    verifiedProgramId: program.programId, verifiedProgramName: program.label, summaryVi: "", summaryEn: "",
    warningVi: null, warningEn: null, deepLinkUrl: "", deepLinkLabel: "", solscanUrl: "", latencyMs: 0, rpcEndpointLabel: "",
  };
  return { wallet, step, sim, tokenQty: demoTokenQuantity(step, step, run), amountUsd: step.amountUsd,
    timestamp, run, runId: run?.id ?? "demo" };
}

function settle(o: DemoOrder) {
  const result = settleDemoStep(o);
  if (!result.ok) throw new Error(result.en);
  return result;
}

function execute(o: DemoOrder) {
  if (!o.run) throw new Error("Missing Demo run");
  const result = settle(o);
  const run = applyStepUpdateToStrategyRun(o.run, o.step.id, {
    state: "executed", amountUsd: result.bookedUsd, demoReceipt: result.receipt,
  }, { nowIso: timestamp });
  return { ...result, run };
}

const borrow = step({ id: "loan", protocol: "kamino", actionKind: "kamino-borrow", amountUsd: 1_000,
  inputMint: SOL_MINT, inputSymbol: "SOL", outputMint: USDC_MINT, outputSymbol: "USDC" });
const repay = step({ id: "repay", protocol: "kamino", actionKind: "kamino-repay", amountUsd: 100,
  outputMint: USDC_MINT, outputSymbol: "USDC" });

describe("Jupiter token-to-token settlement", () => {
  const swap = step({ id: "swap", amountUsd: 130, inputMint: SOL_MINT, inputSymbol: "SOL", outputMint: MSOL_MINT,
    outputSymbol: "mSOL", tokenAmountUi: 1.25 });
  const wallet = depositDemoSol(createInitialPaperWallet(), 2, sol);

  it("transfers SOL basis to mSOL without touching USDC or realizing PnL", () => {
    const result = settle({ ...order(wallet, swap, 1.25, 0.987654321), spotPool: "msol-pool" });
    expect(result.wallet.usdcBalance).toBe(wallet.usdcBalance);
    expect(result.wallet.cumulativeRealizedPnlUsd).toBe(wallet.cumulativeRealizedPnlUsd);
    expect(result.wallet.positions[SOL_MINT]).toMatchObject({ amount: 0.75, costBasisUsd: 75 });
    expect(result.wallet.positions[MSOL_MINT]).toMatchObject({
      symbol: "mSOL", decimals: 9, amount: 0.987654321, costBasisUsd: 125, poolAddress: "msol-pool",
    });
    expect(result.wallet.trades[0]).toMatchObject({ side: "buy", inSymbol: "SOL", outSymbol: "mSOL", notionalUsd: 130 });
    expect(wallet.positions[SOL_MINT].amount).toBe(2);
  });

  it("requires exact input, matching decimals, positive output and simulation evidence", () => {
    const o = order(wallet, swap, 1.25, 0.987654321);
    const wrong = { ...wallet, positions: { [SOL_MINT]: { ...wallet.positions[SOL_MINT], decimals: 6 } } };
    expect(settleDemoStep({ ...o, wallet: wrong }).ok).toBe(false);
    expect(settleDemoStep({ ...o, tokenQty: undefined }).ok).toBe(false);
    for (const changes of [{ inAmountUi: 1.250000001 }, { outputDecimals: 6 }, { outAmountUi: 0 },
      { outAmountUi: 0.9876543211 }, { programIdsInvoked: [] }, { dryRunResized: true }]) {
      expect(settleDemoStep({ ...o, sim: { ...o.sim, ...changes } }).ok).toBe(false);
    }
  });
});

describe("CLMM deposits funded by a prep swap", () => {
  const prep = step({ fundingSource: "lp-prep", feedsLpStepId: "lp" });
  const lp = step({ id: "lp", protocol: "orca", actionKind: "lp-deposit", poolAddress: sol.address,
    inputMint: SOL_MINT, inputSymbol: "SOL", outputSymbol: "SOL/USDC", secondaryInputMint: USDC_MINT,
    secondaryInputSymbol: "USDC", amountUsd: 1_000, dependsOnStepId: prep.id, fundingSource: "wallet" });
  const account = { address: sol.address, executable: false, label: "Orca", owner: PROTOCOL_PROGRAM_IDS.orca.programId };
  const split = computeClmmDepositPreview(1_000, sol.priceUsd, 10, "SOL", { poolVerifiedOnChain: true, baseDecimals: 9 });

  function deposit(wallet: PaperWalletState, run: StrategyRunRecord | null, overrides: Partial<ExecutionStepSpec> = {}) {
    const o = order(wallet, { ...lp, ...overrides }, split.baseTokenAmount, split.baseTokenAmount, run);
    return { ...o, sim: { ...o.sim, outputMint: USDC_MINT, verifiedAccounts: [account], lpDepositSplit: split } };
  }

  it("scales both legs for the $0.0005 quote deficit, but refuses the same standalone deposit", () => {
    const fill = execute(order(createInitialPaperWallet(), prep, 475.58, 4.7558, runFor([prep, lp])));
    expect(split).toMatchObject({ baseTokenAmount: 4.755795, quoteUsdAmount: 524.4205 });
    expect(fill.wallet.usdcBalance).toBe(524.42);
    const standalone = deposit(fill.wallet, null, { dependsOnStepId: undefined });
    expect(settleDemoStep(standalone)).toMatchObject({ ok: false, en: "Insufficient Demo USDC." });
    const result = settle(deposit(fill.wallet, fill.run));
    expect(result.receipt.lpScale).toBeCloseTo(524.42 / 524.4205, 14);
    expect(result.receipt.consumed).toEqual([{ stepId: prep.id, mint: SOL_MINT, quantity: 4.755790465 }]);
    expect(result.wallet.positions[SOL_MINT].amount).toBe(0.000009535);
    expect(result.wallet.usdcBalance).toBe(0);
    expect(result.bookedUsd).toBe(999.999046);
    expect(result.wallet.trades[0].notionalUsd).toBe(999.999046);
  });

  it("scales the received USDC leg when the remaining SOL limits the basket", () => {
    const wallet = executePaperBuy(createInitialPaperWallet(), {
      mint: SOL_MINT, symbol: "SOL", tokenReceived: 10, usdcSpent: 1_000,
    }).state;
    const sell = { ...prep, inputMint: SOL_MINT, inputSymbol: "SOL", outputMint: USDC_MINT,
      outputSymbol: "USDC", actionKind: "sell" as const, amountUsd: 600, tokenAmountUi: 6 };
    const fill = execute(order(wallet, sell, 6, 600, runFor([sell, lp])));
    const result = settle(deposit(fill.wallet, fill.run));
    expect(result.receipt.lpScale).toBeCloseTo(4 / split.baseTokenAmount, 14);
    expect(result.wallet.positions[SOL_MINT]).toBeUndefined();
    expect(result.receipt.consumed).toEqual([{ stepId: prep.id, mint: USDC_MINT,
      quantity: Math.floor(4 * split.quoteUsdAmount / split.baseTokenAmount * 1e6) / 1e6 }]);
  });

  it.each(["borrowed", "lp-prep"] as const)("respects remaining loan credit despite spare wallet USDC (%s)", fundingSource => {
    const swap = { ...prep, fundingSource: "borrowed" as const, dependsOnStepId: borrow.id };
    const wallet = depositDemoSol(createInitialPaperWallet(), 25, sol);
    const loan = execute(order(wallet, borrow, 25, 1_000, runFor([borrow, swap, lp])));
    const fill = execute(order(loan.wallet, swap, 475.58, 4.7558, loan.run));
    const paid = settle(order(fill.wallet, repay, 100, 100));
    const result = settle(deposit(paid.wallet, fill.run, { fundingSource, dependsOnStepIds: [swap.id, borrow.id] }));
    expect(result.receipt).toMatchObject({ borrowedFrom: borrow.id, borrowedSpent: 424.42 });
    expect(result.receipt.lpScale).toBeCloseTo(424.42 / 524.4205, 14);
    expect(result.wallet.usdcBalance).toBe(1_000);
  });

  it("rejects an empty quote balance or a leg rounded down to zero", () => {
    const fill = execute(order(createInitialPaperWallet(), prep, 475.58, 4.7558, runFor([prep, lp])));
    const o = deposit({ ...fill.wallet, usdcBalance: 0 }, fill.run);
    expect(settleDemoStep(o).ok).toBe(false);
    const tiny = deposit({ ...fill.wallet, usdcBalance: 0.000001 }, fill.run);
    tiny.sim.lpDepositSplit = { ...split, baseTokenAmount: 1e-9 };
    expect(settleDemoStep(tiny).ok).toBe(false);
  });
});

describe("Kamino reserve repayment", () => {
  it("settles the compiled stake, borrow and triggered repayment against the executed reserve", () => {
    const { spec } = compile([
      { id: "stake", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL",
        funding: { source: "wallet", weightPct: 80 } },
      { id: "debt", kind: "borrow", protocol: "kamino", collateralLegId: "stake", borrowAsset: "USDC",
        ltvPct: 40, borrowAprPct: 0, liquidationThresholdPct: 80 },
      { id: "reserve", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
      { id: "repay-debt", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop",
        action: "repay", sourceLegId: "reserve", targetLegId: "debt" },
    ], market(sol));
    const flow = buildExecutionFlowFromGenUi({ pool: sol, genUiNode: {
      id: "test", title: "Demo", kind: "genui-app", collapsed: false, poolAddress: sol.address,
      params: DEFAULT_NODE_PARAMS, genUiApp: spec, genUiValues: { shockPct: -25 },
    } });
    const byKind = (action: ExecutionStepSpec["actionKind"]) => flow.steps.find(s => s.actionKind === action)!;
    const buy = byKind("buy"), stake = byKind("stake"), loan = byKind("kamino-collateral");
    const reserve = byKind("hold"), payment = byKind("kamino-repay");
    expect(payment).toMatchObject({ amountUsd: 200, dependsOnStepId: reserve.id, fundingSource: "prior-step" });
    expect(loan).toMatchObject({ amountUsd: 320, inputMint: JITOSOL_MINT });

    const bought = execute(order(createInitialPaperWallet(), buy, 800, 8, runFor(flow.steps)));
    const staked = execute(order(bought.wallet, stake, 8, 6.4, bought.run));
    const borrowed = execute(order(staked.wallet, loan, 6.4, 320, staked.run));
    const pending = order(borrowed.wallet, payment, 200, 200, borrowed.run);
    expect(settleDemoStep(pending)).toMatchObject({ ok: false, en: "Missing or exhausted funding receipt." });
    const ready = applyStepUpdateToStrategyRun(borrowed.run, reserve.id, { state: "executed" });
    const paid = execute({ ...pending, run: ready });
    expect(paid.receipt.consumed).toBeUndefined();
    expect(paid.wallet.usdcBalance).toBe(320);
    expect(paid.wallet.positions[borrowed.receipt.debtKey!].amount).toBe(120);
    expect(paid.wallet.positions[JITOSOL_MINT].amount).toBe(4);
    expect(paid.wallet.trades[0]).toMatchObject({ inSymbol: "USDC", inAmountUi: 200, outSymbol: "jitoSOL", outAmountUi: 4 });
    expect(settleDemoStep({ ...pending, run: paid.run, wallet: paid.wallet }).ok).toBe(false);
  });

  it("prefers this run's unique open loan and rejects ambiguous or unexecuted borrow targets", () => {
    const wallet = depositDemoSol(createInitialPaperWallet(), 50, sol);
    const pending = { ...borrow, id: "pending" };
    const first = execute(order(wallet, borrow, 25, 1_000, runFor([borrow, pending, repay])));
    for (const extra of [{}, { actionKind: undefined }, { actionKind: "kamino-borrow" }, { actionKind: "kamino-collateral" }]) {
      const run = { ...first.run, steps: first.run.steps.map(s => s.stepId === pending.id ? { ...s, ...extra } : s) };
      const o = order(first.wallet, { ...repay, dependsOnStepId: pending.id }, 100, 100, run);
      expect(settleDemoStep(o)).toMatchObject({ ok: false, en: "A single matching USDC loan is required." });
    }
    const second = execute(order(first.wallet, borrow, 25, 1_000, runFor([borrow], "other")));
    expect(settleDemoStep(order(second.wallet, repay, 100, 100)).ok).toBe(false);
    const paid = settle(order(second.wallet, repay, 100, 100, first.run));
    expect(paid.wallet.positions[first.receipt.debtKey!].amount).toBe(900);
    expect(paid.wallet.positions[second.receipt.debtKey!].amount).toBe(1_000);
  });

  it("records zero output when a partial repayment releases less than one collateral atom", () => {
    const wallet = depositDemoSol(createInitialPaperWallet(), 1, sol);
    const loan = settle(order(wallet, { ...borrow, amountUsd: 2 }, 1e-9, 2));
    const paid = settle(order(loan.wallet, { ...repay, amountUsd: 1 }, 1, 1));
    expect(paid.receipt.changes).toHaveLength(2);
    expect(paid.wallet.trades[0]).toMatchObject({ inAmountUi: 1, outAmountUi: 0, outSymbol: repay.outputSymbol });
  });
});

describe("Unlisted mint identity and precision", () => {
  const mint = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
  const asset = "FARTCOIN";
  const pool = { ...WIF_POOL, baseMint: mint, baseSymbol: asset, name: "FARTCOIN / USDC", address: "pool-fartcoin" };

  it("binds synthetic funding, supply, withdrawal and spot swap to the same mint", () => {
    const { spec } = compile([
      { id: "supply", kind: "supply", protocol: "kamino", asset, funding },
      { id: "spot", kind: "spot", asset: "WIF", funding: { source: "leg", legId: "supply", sharePct: 100 } },
    ], market(pool, WIF_POOL));
    expect(spec.executionSteps?.map(s => [s.action, s.inputMint, s.outputMint])).toEqual([
      ["swap", USDC_MINT, mint],
      ["supply", mint, undefined],
      ["withdraw", mint, mint],
      ["swap", mint, WIF_POOL.baseMint],
    ]);
  });

  it("never substitutes the SOL output mint for an ambiguous unlisted input", () => {
    const half = { ...funding, weightPct: 50 };
    const legs = [
      { id: "primary", kind: "spot", asset: "WIF", funding: half },
      { id: "supply", kind: "supply", protocol: "kamino", asset, funding: half },
      { id: "dest", kind: "spot", asset: "SOL", funding: { source: "leg", legId: "supply", sharePct: 100 } },
    ];
    const swap = (...pools: SolanaPool[]) => compile(legs, market(WIF_POOL, sol, ...pools))
      .spec.executionSteps?.find(s => s.id === "step_dest");
    expect(swap(pool)).toMatchObject({ inputMint: mint, outputMint: SOL_MINT });
    const ambiguous = swap(pool, { ...pool, address: "another-pool", baseMint: MSOL_MINT });
    expect(ambiguous).toMatchObject({ inputSymbol: asset, outputMint: SOL_MINT });
    expect(ambiguous?.inputMint).toBeUndefined();
  });

  it("keeps the unlisted mint for collateral and for explicit trigger outputs and inputs", () => {
    const { spec } = compile([
      { id: "spot", kind: "spot", asset, funding },
      { id: "loan", kind: "borrow", protocol: "kamino", collateralLegId: "spot", borrowAsset: "USDC", ltvPct: 40 },
      { id: "dip", kind: "conditional-trigger", watchAsset: asset, triggerPct: -20, direction: "drop",
        action: "buy-dip", sourceLegId: "loan" },
    ], market(pool));
    expect(spec.executionSteps?.find(s => s.action === "borrow")).toMatchObject({ inputMint: mint, outputMint: USDC_MINT });
    expect(spec.executionSteps?.find(s => s.id === "step_dip")).toMatchObject({ inputMint: USDC_MINT, outputMint: mint });
    const sale = compile([
      { id: "spot", kind: "spot", asset, funding },
      { id: "tp", kind: "conditional-trigger", watchAsset: asset, triggerPct: 20, direction: "rise",
        action: "take-profit", sourceLegId: "spot" },
    ], market(pool));
    expect(sale.spec.executionSteps?.find(s => s.id === "step_tp")).toMatchObject({ inputMint: mint, outputMint: USDC_MINT });
  });

  it("uses registry, then explicit primary, then only one unique base or quote mint across evidence", () => {
    const quote = { ...sol, quoteSymbol: asset.toLowerCase(), quoteMint: mint };
    const primary = { symbol: asset, mint, pool, priceUsd: pool.priceUsd };
    const conflict = { ...pool, baseMint: MSOL_MINT };
    expect(resolveMintFromEvidence("SOL", market(pool), { ...primary, symbol: "SOL" })).toBe(SOL_MINT);
    expect(resolveMintFromEvidence("", market(sol), { ...primary, symbol: "SOL", mint: SOL_MINT })).toBeUndefined();
    expect(resolveMintFromEvidence(asset, market(conflict), primary)).toBe(mint);
    expect(resolveMintFromEvidence(asset)).toBeUndefined();
    expect(resolveMintFromEvidence(asset, market(quote))).toBe(mint);
    expect(resolveMintFromEvidence(asset, { ...market(sol), poolsByMint: { [mint]: pool } })).toBe(mint);
    expect(resolveMintFromEvidence(asset, market(pool, quote))).toBe(mint);
    expect(resolveMintFromEvidence(asset, { ...market(quote), poolsByMint: { [MSOL_MINT]: conflict } })).toBeUndefined();
  });

  it("matches the server pool trust predicate for unlisted base candidates", () => {
    for (const candidate of [pool, { ...pool, baseSymbol: "$fartcoin" }, { ...pool, baseSymbol: "OTHER" },
      { ...pool, baseMint: "" }, { ...pool, priceUsd: 0 }, { ...pool, priceUsd: NaN },
      { ...pool, suspiciousFlags: ["suspect"] }, { ...pool, quoteSymbol: "PAXG", quoteMint: PAXG_POOL.baseMint }]) {
      const trusted = isTrustedPoolForBaseSymbol(candidate, asset);
      expect(resolveMintFromEvidence(asset, market(candidate))).toBe(trusted ? candidate.baseMint : undefined);
    }
  });

  it("pins an unlisted balance at its native scale, using six places only when no precision is available", () => {
    const sell = step({ inputMint: mint, inputSymbol: asset, tokenAmountUi: 12.349876543 });
    const entries = [{ step: sell, live: sell }];
    for (const decimals of [0, 2]) {
      const wallet = executePaperBuy(createInitialPaperWallet(), {
        mint, symbol: asset, decimals, usdcSpent: 200, tokenReceived: 20,
      }).state;
      expect(pinDemoPlan(entries, 1, wallet)[0].sizing.tokenAmountUi).toBe(decimals === 0 ? 12 : 12.34);
    }
    expect(pinDemoPlan(entries)[0].sizing.tokenAmountUi).toBe(12.349876);
    expect(pinDemoPlan(entries, 1, null)[0].sizing.tokenAmountUi).toBe(12.349876);
    const known = { ...sell, inputMint: SOL_MINT };
    expect(pinDemoPlan([{ step: known, live: known }])[0].sizing.tokenAmountUi).toBe(12.349876543);
  });

  it.each([[0, 5], [2, 4.76], [9, 4.755795]])("limits a CLMM preview to %i base decimals", (baseDecimals, expected) => {
    const split = computeClmmDepositPreview(1_000, 100, 10, asset, { baseDecimals });
    expect(split.baseTokenAmount).toBe(expected);
    expect(split.baseTokenAmount * 100 + split.quoteUsdAmount).toBeCloseTo(1_000, 8);
    const low = computeClmmDepositPreview(1_000, 0.75, 10, asset, { baseDecimals });
    expect(low.baseTokenAmount).toBe(Number(low.baseTokenAmount.toFixed(Math.min(4, baseDecimals))));
  });
});

describe("Wallet Surgery USDC and SOL identity", () => {
  function surgery(priceUsd: number, baseMint = SOL_MINT, partial = false) {
    const holding = { mint: USDC_MINT, symbol: "USDC", name: "USDC", decimals: 6, amount: 1_000,
      priceUsd, valueUsd: priceUsd * 1_000, tokenProgram: "spl-token" as const };
    const portfolio = { address: "demo", solBalance: 0, solPriceUsd: 100, totalValueUsd: holding.valueUsd,
      tokenCount: 1, token2022Count: 0, rpcSource: "demo-paper-wallet", fetchedAt: timestamp,
      holdings: [holding], defiIncomplete: partial };
    const report: WalletSurgeryReport = {
      ...portfolio, label: "Demo", source: "demo-wallet", ledger: walletLedger(portfolio),
      riskyBeforeUsd: 0, goldBeforeUsd: 0, stableBeforeUsd: holding.valueUsd, riskySharePct: 0,
      topRiskSharePct: 0, topRiskSymbol: "", redFlagCount: 0, maxExitSlippagePct: null,
      solCandles90d: [], goldCandles90d: [],
      auditedHoldings: [{ ...holding, weightPct: 100, bucket: "stable", riskLevel: "ok", flagsVi: [], flagsEn: [],
        hasPermanentDelegate: false, mintAuthorityActive: false, freezeAuthorityActive: false, transferFeeBps: 0,
        exitSlippagePct: null }],
    };
    const pool = { ...sol, baseSymbol: "WSOL", baseMint };
    const spec = buildWalletSurgerySpec({ report, pool, rebalanceTargetPool: pool, solPool: pool, paxgPool: PAXG_POOL });
    return { spec, pool };
  }

  it("accepts $0.99986 and WSOL only for the canonical SOL mint and a complete wallet", () => {
    const { spec, pool } = surgery(0.99986);
    expect(executionIssue(spec, pool)).toBeUndefined();
    expect(spec.executionSteps?.[0]).toMatchObject({ inputMint: USDC_MINT, outputMint: SOL_MINT });
    expect(surgery(0.99986, MSOL_MINT).spec.projectionOnly).toBe("identity");
    expect(() => surgery(0.99986, SOL_MINT, true)).toThrow(/incomplete or encumbered wallet/);
  });

  it.each([0.72, 1.04, 0.99499, 1.00501])("blocks USDC at $%s outside the peg band", price => {
    const { spec } = surgery(price);
    expect(spec.projectionOnly).toBe("funding");
    expect(spec.walletExecution).toBeUndefined();
  });
});

describe("Vietnamese borrow intent and token audit", () => {
  it.each([
    ["100 SOL: stake JitoSOL rồi vay 40% USDC trên Kamino", 40],
    ["vay 40% trên Kamino", 40],
    ["vay 37,5% USDC", 37.5],
    ["vay 8% APR", undefined],
    ["vay 8% APY", undefined],
    ["vay 30% USDC, LTV 25%", 25],
  ])("parses the requested LTV in %s", (prompt, ltv) => {
    expect(readIntent(prompt, "vi")).toMatchObject({ borrow: true, ltv });
  });

  function audit(locale: string, changes: Partial<NonNullable<GatheredEvidence["risk"]>["onChain"]> = {}) {
    const { evidence, quote } = solAuditFixture(WIF_POOL, usdc.amount);
    const outputAtoms = Math.floor(usdc.amount * 1e6 / WIF_POOL.priceUsd);
    quote.outputDecimals = 6;
    quote.outAmount = String(outputAtoms);
    quote.otherAmountThreshold = String(Math.floor(outputAtoms * 0.995));
    const risk = evidence.risk!;
    risk.effectiveTop10Pct = 10;
    risk.coingecko.isHoneypot = false;
    risk.onChain = { ...risk.onChain, decimals: 6, mintAuthority: null, freezeAuthority: null, ...changes };
    const { spec } = compile([{ id: "wif", kind: "spot", asset: "WIF", funding }], evidence, "token-audit", locale);
    const alert = spec.widgets.find(w => w.type === "alert");
    if (!alert || alert.type !== "alert") throw new Error("Missing audit alert");
    return alert.message;
  }

  it.each([["vi", "Đã hủy"], ["en", "Revoked"]])("reports revoked WIF authorities exactly once in %s", (locale, status) => {
    const message = audit(locale);
    expect(message).toContain("Mint/Freeze: " + status);
    expect(message.match(/mint\/freeze/gi)).toHaveLength(1);
    expect(message.length).toBeLessThanOrEqual(240);
  });

  it("suppresses revocation for active authorities, failed RPC or another mint", () => {
    for (const changes of [{ ok: false }, { mint: SOL_MINT }, { mintAuthority: SOL_MINT }, { freezeAuthority: SOL_MINT }]) {
      expect(audit("en", changes)).not.toContain("Mint/Freeze: Revoked");
    }
  });
});
