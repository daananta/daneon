import Decimal from "decimal.js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { computePipelineDemoFundingCheck, type ExecutionStepSpec } from "../execution-flow";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { computePaperPortfolioStats, createInitialPaperWallet, executePaperBuy,
  loadPaperWallet, PAPER_WALLET_STORAGE_KEY, type PaperWalletState } from "../paper-wallet";
import { buildDemoWalletPortfolioSnapshot } from "../solana-wallet-client";
import { walletLedger } from "../wallet-ledger";
import { buildDemoPortfolioAnalytics } from "../portfolio-analytics";
import { JITOSOL_MINT, PROTOCOL_PROGRAM_IDS, type ProtocolSimulateResponse } from "../protocol-simulate";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";
import { applyStepUpdateToStrategyRun, loadStrategyRuns, STRATEGY_RUNS_STORAGE_KEY, type StrategyRunRecord } from "../strategy-runs";
import { demoPriceSources, DEMO_KAMINO_COLLATERAL_PREFIX, DEMO_KAMINO_DEBT_PREFIX, DEMO_KAMINO_SUPPLY_PREFIX } from "../demo/positions";
import { reconcilesReceipt } from "../demo/reconcile";
import { demoLocks } from "./helpers/demo-locks";
import { demoReceiptChips } from "../demo/receipt";
import { demoTokenQuantity, matchesDemoPlan, pinDemoPlan } from "../demo/run";
import { settleDemoStep, type DemoOrder, type DemoSettlement } from "../demo/settle";

const timestamp = "2026-12-12T00:00:00.000Z";
function order(wallet: PaperWalletState, overrides: Partial<ExecutionStepSpec> = {}, simulation: Partial<ProtocolSimulateResponse> = {}): DemoOrder {
  const step: ExecutionStepSpec = {
    id: "loan", stepNumber: 1, protocol: "kamino", actionKind: "kamino-borrow",
    inputMint: SOL_MINT, inputSymbol: "SOL", outputMint: USDC_MINT, outputSymbol: "USDC",
    titleVi: "Vay", titleEn: "Borrow", subtitleVi: "", subtitleEn: "", amountUsd: 60,
    deepLinkUrl: "", deepLinkLabel: "", ...overrides,
  };
  const program = PROTOCOL_PROGRAM_IDS[step.protocol as keyof typeof PROTOCOL_PROGRAM_IDS];
  const sim: ProtocolSimulateResponse = {
    protocol: step.protocol, protocolLabel: step.protocol, ok: true, simulationMode: "public-dry-run",
    simulatedSigner: PUBLIC_DRY_RUN_SIGNER, slot: 12, unitsConsumed: 300, priceImpactPct: null,
    verificationScope: "bpf-tx-simulation", programIdsInvoked: [program.programId], programsInvoked: [],
    verifiedProgramId: program.programId, verifiedProgramName: program.label, routeLabels: [program.label],
    logs: [], summaryVi: "", summaryEn: "", warningVi: null, warningEn: null, deepLinkUrl: "", deepLinkLabel: "",
    solscanUrl: "", latencyMs: 0, rpcEndpointLabel: "", inputMint: step.inputMint, outputMint: step.outputMint,
    inAmountUi: 1.000000001, outAmountUi: step.amountUsd, outSymbol: step.outputSymbol, ...simulation,
  };
  return { wallet, step, sim, amountUsd: step.amountUsd, runId: "run", run: null, timestamp };
}

function funded(qty = 2, cost = 200) {
  return executePaperBuy(createInitialPaperWallet(), {
    mint: SOL_MINT, symbol: "SOL", tokenReceived: qty, usdcSpent: cost,
  }).state;
}

function settle(o: DemoOrder): DemoSettlement {
  const r = settleDemoStep(o);
  if (!r.ok) throw new Error(r.en);
  return r;
}

function recorded(o: DemoOrder, result: DemoSettlement): StrategyRunRecord {
  const run: StrategyRunRecord = {
    id: o.runId, sourceGenUiNodeId: "node", specId: "spec", executionMode: "batch", tradingMode: "demo",
    titleVi: "Demo", titleEn: "Demo", baseMint: SOL_MINT, baseSymbol: "SOL", poolAddress: "",
    createdAt: timestamp, updatedAt: timestamp, capitalUsd: o.amountUsd, entryPriceUsd: 100,
    status: "in_progress", steps: [{ ...o.step, stepId: o.step.id, updatedAt: timestamp, state: "pending" }],
    demoPlan: pinDemoPlan([{ step: o.step, live: o.step }]),
  };
  return applyStepUpdateToStrategyRun(run, o.step.id, {
    state: "executed", amountUsd: o.amountUsd, demoReceipt: result.receipt, outAmountUi: o.sim.outAmountUi,
  }, { nowIso: timestamp });
}

function repay(wallet: PaperWalletState, amountUsd: number) {
  return order(wallet, { id: "repay", actionKind: "kamino-repay", inputMint: USDC_MINT, inputSymbol: "USDC", amountUsd },
    { inAmountUi: amountUsd });
}

function buy(wallet: PaperWalletState, amountUsd = 60) {
  return order(wallet, { id: "buy", protocol: "jupiter", actionKind: "buy", amountUsd, inputMint: USDC_MINT,
    inputSymbol: "USDC", outputMint: SOL_MINT, outputSymbol: "SOL" },
    { inputDecimals: 6, outputDecimals: 9, inAmountUi: amountUsd, outAmountUi: 0.599999999 });
}

const find = (wallet: PaperWalletState, prefix: string) => Object.values(wallet.positions).find(p => p.mint.startsWith(prefix));
const beforeStore = useWorkbenchStore.getState();
afterEach(() => { useWorkbenchStore.setState(beforeStore, true); vi.unstubAllGlobals(); });

describe("Demo settlement", () => {
  it("previews and books identical mint-specific legs, without touching the input wallet", () => {
    const o = order(funded());
    const initial = structuredClone(o.wallet);
    const preview = settle(o);
    expect(o.wallet).toEqual(initial);
    expect(settle(o)).toEqual(preview);
    expect(demoReceiptChips(preview.receipt, false).map(c => c.text)).toEqual([
      "−1.000000001 SOL", "Collateral +1.000000001 SOL", "+60 USDC", "Debt +60 USDC",
    ]);
    expect(preview.wallet.usdcBalance).toBe(860);
    expect(preview.wallet.positions[SOL_MINT].amount).toBe(0.999999999);
    expect(find(preview.wallet, DEMO_KAMINO_DEBT_PREFIX)?.costBasisUsd).toBe(-60);
    expect(computePaperPortfolioStats(preview.wallet, { [SOL_MINT]: 80 }).totalEquityUsd).toBe(960);
    expect(buildDemoPortfolioAnalytics(preview.wallet, { [SOL_MINT]: 80 }).defiDebtUsd).toBe(60);
  });

  it("conserves atoms and basis through a loan, partial repayment, reload and final repayment", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 1_999_999_999 }), fc.integer({ min: 1_000_000, max: 59_000_000 }),
      (atoms, micros) => {
        const initial = funded(2, 201.123456);
        const loan = settle(order(initial, {}, { inAmountUi: atoms / 1e9 }));
        const partial = settle(repay(loan.wallet, micros / 1e6));
        const locked = find(partial.wallet, DEMO_KAMINO_COLLATERAL_PREFIX)!;
        const free = partial.wallet.positions[SOL_MINT];
        expect(new Decimal(locked.amount).plus(free.amount).eq(2)).toBe(true);
        expect(new Decimal(locked.costBasisUsd).plus(free.costBasisUsd).eq(201.123456)).toBe(true);
        const done = settle(repay(JSON.parse(JSON.stringify(partial.wallet)), (60_000_000 - micros) / 1e6));
        expect(done.wallet.usdcBalance).toBe(initial.usdcBalance);
        expect(Object.keys(done.wallet.positions)).toEqual([SOL_MINT]);
        expect(done.wallet.positions[SOL_MINT]).toMatchObject({ amount: 2, costBasisUsd: 201.123456 });
        expect(done.wallet.cumulativeRealizedPnlUsd).toBe(0);
      }), { numRuns: 120 });
  });

  it("rounds partial releases down in integer atoms even at a 20-digit division boundary", () => {
    const qty = 1000.020000001;
    const borrowed = settle(order(funded(qty), {}, { inAmountUi: qty })).wallet;
    const partial = settle(repay(borrowed, 59.999999)).wallet;
    expect(find(partial, DEMO_KAMINO_COLLATERAL_PREFIX)?.amount).toBe(16668 / 1e9);
    expect(find(partial, DEMO_KAMINO_DEBT_PREFIX)?.amount).toBe(1 / 1e6);
    expect(partial.positions[SOL_MINT].amount).toBe(1000019983333 / 1e9);
    const closed = settle(repay(partial, 0.000001)).wallet;
    expect(Object.keys(closed.positions)).toEqual([SOL_MINT]);
    expect(closed.positions[SOL_MINT].amount).toBe(qty);
    expect(settleDemoStep(repay(borrowed, 0.000001)).ok).toBe(false);
  });

  it("includes underlying marks, locked inventory and negative obligations in the chat snapshot", () => {
    const loan = order(funded(10, 1000), { amountUsd: 600 }, { inAmountUi: 10 });
    const wallet = settle(loan).wallet;
    const snapshot = buildDemoWalletPortfolioSnapshot(wallet, [], { [SOL_MINT]: 70 });
    expect(snapshot.totalValueUsd).toBe(700);
    expect(walletLedger(snapshot)).toMatchObject({ net: 700, locked: 700, debt: 600, spot: 600, partial: false, readOnly: true });
    expect(snapshot.holdings).toHaveLength(1);
    expect(walletLedger(buildDemoWalletPortfolioSnapshot(wallet, [])).partial).toBe(true);
    expect(settleDemoStep({ ...loan, step: { ...loan.step, loopIterations: 2 } }).ok).toBe(false);
  });

  it("never debits a nonexistent loan, releases another loan or overpays", () => {
    const wallet = funded(3);
    const a = settle(order(wallet));
    const b = settle(order(a.wallet, { id: "other" }));
    const initial = structuredClone(b.wallet);
    for (const o of [repay(wallet, 1), repay(a.wallet, 60.000001), repay(b.wallet, 1)]) {
      expect(settleDemoStep(o).ok).toBe(false);
    }
    const paid = settle({ ...repay(b.wallet, 60), run: recorded(order(wallet), a),
      step: { ...repay(b.wallet, 60).step, dependsOnStepId: "loan" } });
    expect(find(paid.wallet, DEMO_KAMINO_DEBT_PREFIX)?.mint).toContain(":other:");
    expect(find(paid.wallet, DEMO_KAMINO_COLLATERAL_PREFIX)?.amount).toBe(1.000000001);
    expect(b.wallet).toEqual(initial);
  });

  it("uses the booked jitoSOL output for downstream collateral instead of the original SOL count", () => {
    const stake = order(funded(), { id: "stake", protocol: "jito", actionKind: "stake", outputMint: JITOSOL_MINT,
      outputSymbol: "jitoSOL", amountUsd: 200 }, { inAmountUi: 2, outAmountUi: 1.545678901 });
    const staked = settle(stake);
    const run = recorded(stake, staked);
    const o = order(staked.wallet, { inputMint: JITOSOL_MINT, dependsOnStepId: "stake", tokenAmountUi: 2 },
      { inAmountUi: 1.545678901 });
    const tokenQty = demoTokenQuantity(o.step, o.step, run);
    expect(tokenQty).toBe(1.545678901);
    expect(demoTokenQuantity(o.step, { amountUsd: 30, collateralAmountUsd: 100 }, run)).toBe(0.77283945);
    expect(settle({ ...o, tokenQty, run }).wallet.positions[JITOSOL_MINT]).toBeUndefined();
    expect(settleDemoStep({ ...o, tokenQty: 2, run }).ok).toBe(false);
    const erased = { ...run, steps: run.steps.map(s => ({ ...s, demoReceipt: undefined })) };
    expect(demoTokenQuantity(o.step, o.step, erased)).toBeUndefined();
    expect(settleDemoStep({ ...o, tokenQty, run: erased }).ok).toBe(false);
    const failed = { ...run, steps: run.steps.map(s => ({ ...s, state: "error" as const })) };
    expect(settleDemoStep({ ...o, tokenQty, run: failed }).ok).toBe(false);
  });

  it("rejects a different mint, resized amount, missing evidence or one atom short", () => {
    const wallet = funded(1);
    const initial = structuredClone(wallet);
    for (const sim of [{}, { inAmountUi: 1, outAmountUi: 59 }, { inAmountUi: 1, slot: null },
      { inAmountUi: 1, dryRunResized: true },
      { inAmountUi: 1, inputMint: JITOSOL_MINT }, { inAmountUi: 1, programIdsInvoked: [] },
      { inAmountUi: 1, simulatedSigner: "other" }, { inAmountUi: 0.1234567891 }]) {
      expect(settleDemoStep(order(wallet, {}, sim)).ok).toBe(false);
    }
    expect(settleDemoStep(buy({ ...wallet, usdcBalance: 59.999999 })).ok).toBe(false);
    expect(wallet).toEqual(initial);
  });

  it("moves only the requested supply mint, including the last micro-USDC", () => {
    const start = funded();
    const supply = order(start, { actionKind: "kamino-supply", inputMint: USDC_MINT, amountUsd: 101.000001 },
      { inAmountUi: 101.000001 });
    const supplied = settle(supply).wallet;
    expect(find(supplied, DEMO_KAMINO_SUPPLY_PREFIX)?.amount).toBe(101.000001);
    expect(supplied.usdcBalance).toBe(698.999999);
    const withdraw = order(supplied, { ...supply.step, actionKind: "lp-withdraw" }, { inAmountUi: 101.000001 });
    expect(settleDemoStep({ ...withdraw, step: { ...withdraw.step, outputMint: SOL_MINT },
      sim: { ...withdraw.sim, outputMint: SOL_MINT } }).ok).toBe(false);
    expect(settle(withdraw).wallet.usdcBalance).toBe(800);
  });

  it("accounts for loan proceeds by receipt and cannot spend them twice using unrelated cash", () => {
    const loan = order(funded());
    const fundedLoan = settle(loan);
    const run = recorded(loan, fundedLoan);
    const a = buy(fundedLoan.wallet, 50);
    a.step.fundingSource = "borrowed";
    a.step.dependsOnStepId = "loan";
    const filled = settle({ ...a, run });
    run.steps.push(recorded(a, filled).steps[0]);
    const b = buy(filled.wallet, 10.000001);
    b.step = { ...a.step, id: "b", amountUsd: b.amountUsd };
    expect(settleDemoStep({ ...b, run }).ok).toBe(false);
    expect(filled.wallet.usdcBalance).toBe(810);
    const other = settle(repay(filled.wallet, 5));
    const spending = buy(other.wallet, 6);
    spending.step = { ...a.step, id: "c", amountUsd: 6 };
    expect(settleDemoStep({ ...spending, run }).ok).toBe(false);
  });

  it("exposes the same underlying mark for locked inventory and preserves negative equity", () => {
    const collateral = order(funded(2, 990), {}, { inAmountUi: 2 });
    const borrowed = settle(collateral).wallet;
    const spent = { ...borrowed, usdcBalance: 0.000001 };
    expect(demoPriceSources(spent.positions)).toEqual([{ mint: SOL_MINT, poolAddress: "" }]);
    const prices = { [SOL_MINT]: 5 };
    const equivalent = computePaperPortfolioStats(spent, prices);
    expect(equivalent.totalEquityUsd).toBe(-49.999999);
    expect(buildDemoPortfolioAnalytics(spent, prices)).toMatchObject({
      totalEquityUsd: equivalent.totalEquityUsd, availableUsdcUsd: 0.000001, defiDebtUsd: 60,
    });
    const almostRepaid = settle(repay(borrowed, 59.999999)).wallet;
    expect(buildDemoPortfolioAnalytics(almostRepaid, prices).defiDebtUsd).toBe(0.000001);
  });

  it("refuses positive sub-dollar orders and pins a scaled plan at native precision", () => {
    const o = buy(funded(), 0.999999);
    expect(settleDemoStep(o).ok).toBe(false);
    const step = order(funded(), { tokenAmountUi: 1.000000003, collateralAmountUsd: 90.000003 }).step;
    const plan = pinDemoPlan([{ step, live: step }], 0.5);
    expect(plan[0].sizing).toMatchObject({ amountUsd: 30, tokenAmountUi: 0.500000001, collateralAmountUsd: 45.000001 });
    expect(matchesDemoPlan([{ step, live: { amountUsd: 90 } }], JSON.parse(JSON.stringify(plan)))).toBe(true);
    expect(matchesDemoPlan([{ step, live: step }], [{ ...plan[0], sizing: { amountUsd: -15 } }])).toBe(false);
  });

  it("honors exact cash deficits and one lamport during funding checks", () => {
    const wallet = funded(1);
    const cash = buy(wallet, 800.000001).step;
    const token = order(wallet, { tokenAmountUi: 1.000000001, fundingSource: "wallet" }).step;
    const check = computePipelineDemoFundingCheck([cash, token].map(step => ({ step, live: { ...step, active: true } })), wallet, 60);
    expect(check).toMatchObject({ hasShortfall: true, usdcShortfall: 0.000001 });
    expect(check.tokenShortfalls).toHaveLength(1);
    const chained = { ...token, fundingSource: "prior-step" as const, dependsOnStepId: cash.id };
    const fromBuy = computePipelineDemoFundingCheck([cash, chained].map(step => ({ step, live: { ...step, active: true } })), wallet, 60);
    expect(fromBuy.tokenShortfalls).toHaveLength(0);
  });

  it("preserves both LP legs, rejects an unfunded second leg and returns only the matching basket", () => {
    const account = { address: "pool", label: "Orca", owner: PROTOCOL_PROGRAM_IDS.orca.programId, executable: false };
    const deposit = order(funded(), { protocol: "orca", actionKind: "lp-deposit", poolAddress: "pool",
      secondaryInputMint: USDC_MINT, amountUsd: 200 }, { verifiedAccounts: [account],
      lpDepositSplit: { poolOwnerProgram: account.owner, poolVerifiedOnChain: true, baseTokenAmount: 1.000000001,
        baseSymbol: "SOL", quoteUsdAmount: 99.999999, lowerPriceUsd: 80, upperPriceUsd: 120 } });
    const short = { ...deposit.wallet, usdcBalance: 99.999998 };
    expect(settleDemoStep({ ...deposit, wallet: short }).ok).toBe(false);
    expect(short.positions[SOL_MINT].amount).toBe(2);
    const prep = buy(deposit.wallet);
    const prepFill = settle(prep);
    const run = recorded(prep, prepFill);
    const scaled = settle({ ...deposit, wallet: prepFill.wallet, run, step: { ...deposit.step, dependsOnStepId: prep.step.id } });
    expect(scaled.receipt.lpScale).toBeLessThan(1);
    expect(scaled.receipt.consumed).toEqual([{ stepId: prep.step.id, mint: SOL_MINT, quantity: prep.sim.outAmountUi }]);
    const repeated = { ...run, steps: [...run.steps, recorded(deposit, scaled).steps[0]] };
    expect(settleDemoStep({ ...deposit, wallet: scaled.wallet, run: repeated,
      step: { ...deposit.step, id: "another", dependsOnStepId: prep.step.id } }).ok).toBe(false);
    expect(settleDemoStep({ ...deposit, wallet: prepFill.wallet, run: null,
      step: { ...deposit.step, dependsOnStepId: prep.step.id } }).ok).toBe(false);
    expect(scaled.bookedUsd).toBe(119.999999);
    expect(scaled.wallet.trades[0].notionalUsd).toBe(scaled.bookedUsd);
    expect(scaled.wallet.positions[SOL_MINT].amount).toBe(2);
    expect(scaled.receipt.changes.find(c => c.account === "lp" && c.mint === USDC_MINT)?.quantity).toBe(59.999999);
    expect(scaled.wallet.trades[0]).toMatchObject({ side: "transfer", demoReceipt: scaled.receipt });
    const returned = settle({ ...deposit, wallet: scaled.wallet, amountUsd: scaled.bookedUsd,
      step: { ...deposit.step, actionKind: "lp-withdraw" } });
    expect(returned.wallet.usdcBalance).toBe(prepFill.wallet.usdcBalance);
    expect(returned.wallet.positions[SOL_MINT].amount).toBe(prepFill.wallet.positions[SOL_MINT].amount);
    const locked = settle(deposit);
    expect(locked.wallet.usdcBalance).toBe(700.000001);
    const withdrawal = { ...deposit, wallet: locked.wallet, step: { ...deposit.step, actionKind: "lp-withdraw" as const } };
    expect(settleDemoStep({ ...withdrawal, amountUsd: 100 }).ok).toBe(false);
    expect(settleDemoStep({ ...withdrawal, sim: { ...withdrawal.sim, verifiedAccounts: [{ ...account, address: "other" }] } }).ok).toBe(false);
    const redeemed = settle(withdrawal).wallet;
    expect(redeemed.usdcBalance).toBe(800);
    expect(Object.keys(redeemed.positions)).toEqual([SOL_MINT]);
    expect(redeemed.positions[SOL_MINT]).toMatchObject({ amount: 2, costBasisUsd: 200 });
  });
});

describe("atomic Demo workspace", () => {
  it("persists a single snapshot, reopens it, rejects duplicate settlement, and preserves old real runs", async () => {
    demoLocks();
    const initial = createInitialPaperWallet();
    const o = buy(initial);
    const fill = settle(o);
    const run = recorded(o, fill);
    const data = new Map<string, string>();
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([{ ...run, id: "legacy" }, { ...run, id: "real", tradingMode: "real" }]));
    const setItem = vi.fn((key: string, value: string) => data.set(key, value));
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem } });
    expect(loadStrategyRuns().map(r => r.id)).toEqual(["legacy", "real"]);
    beforeStore.hydrateFromStorage();
    const observed = useWorkbenchStore.getState().paperWallet;
    expect(await beforeStore.commitDemoStep(observed, fill.wallet, run, "buy")).toBe(true);
    expect(setItem).toHaveBeenCalledOnce();
    expect(setItem.mock.calls[0][0]).toBe(PAPER_WALLET_STORAGE_KEY);
    const restored = loadPaperWallet();
    const runs = loadStrategyRuns();
    expect(restored.usdcBalance).toBe(940);
    const resumed = runs.find(r => r.id === run.id)!;
    expect(resumed.steps[0].demoReceipt).toEqual(fill.receipt);
    expect(matchesDemoPlan([{ step: o.step, live: { amountUsd: 500 } }], resumed.demoPlan!)).toBe(true);
    expect(matchesDemoPlan([{ step: { ...o.step, inputMint: SOL_MINT }, live: o.step }], resumed.demoPlan!)).toBe(false);
    expect(resumed.demoPlan![0].sizing.amountUsd).toBe(60);
    useWorkbenchStore.setState({ paperWallet: restored, strategyRuns: runs });
    expect(settleDemoStep({ ...o, run: resumed, wallet: restored }).ok).toBe(false);
    expect(await beforeStore.commitDemoStep(restored, fill.wallet, run, "buy")).toBe(false);
    expect(await beforeStore.commitDemoStep(initial, fill.wallet, run, "buy")).toBe(false);
    expect(setItem).toHaveBeenCalledOnce();
    expect(await beforeStore.resetPaperWalletState(useWorkbenchStore.getState().paperWallet)).toBe(true);
    expect(loadStrategyRuns().map(r => r.id)).toEqual(["real"]);
    expect(loadPaperWallet().usdcBalance).toBe(1000);
  });

  it("recovers rows read-only without inventing a new deposit or erasing invalid debt", () => {
    const setItem = vi.fn();
    for (const payload of ["{", JSON.stringify({ positions: {}, trades: [] }),
      JSON.stringify({ ...funded(), positions: { ...funded().positions, "defi:kamino-debt:bad": {} } })]) {
      vi.stubGlobal("window", { localStorage: { getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? payload : null, setItem } });
      const wallet = loadPaperWallet();
      expect(wallet.readOnly).toBe(true);
      expect(wallet.usdcBalance).toBeLessThan(1000);
      expect(settleDemoStep(buy(wallet)).ok).toBe(false);
      expect(buildDemoPortfolioAnalytics(wallet, { [SOL_MINT]: 100 }).partial).toBe(true);
    }
    expect(setItem).not.toHaveBeenCalled();
  });

  it("serializes racing Demo commits and rejects one-atom discrepancies before persistence", async () => {
    const initial = createInitialPaperWallet();
    const o = buy(initial);
    const fill = settle(o);
    const run = recorded(o, fill);
    const data = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => data.set(key, value));
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem } });
    const { request } = demoLocks();
    useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: initial, strategyRuns: [] });
    const bad = { ...fill.wallet, usdcBalance: fill.wallet.usdcBalance + 0.000001 };
    expect(reconcilesReceipt(initial, bad, fill.receipt)).toBe(false);
    expect(await beforeStore.commitDemoStep(initial, bad, run, "buy")).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    const write = () => beforeStore.commitDemoStep(initial, fill.wallet, run, "buy");
    expect(await Promise.all([write(), write()])).toEqual([true, false]);
    expect(request).toHaveBeenCalledTimes(3); // invalid, winner, duplicate
    expect(setItem).toHaveBeenCalledOnce();
    expect(loadPaperWallet().usdcBalance).toBe(940);
    expect(loadStrategyRuns()).toHaveLength(1);
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(940);
  });

  it("refuses to overwrite a newer snapshot from a second browser tab", async () => {
    demoLocks();
    const other = JSON.stringify({ ...funded(), usdcBalance: 44 });
    let current = JSON.stringify(createInitialPaperWallet());
    const setItem = vi.fn((_key: string, value: string) => { current = value; });
    vi.stubGlobal("window", { localStorage: { setItem, getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? current : null } });
    const prior = loadPaperWallet();
    const o = buy(prior);
    const fill = settle(o);
    useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: prior, strategyRuns: [] });
    current = other;
    expect(await beforeStore.commitDemoStep(prior, fill.wallet, recorded(o, fill), "buy")).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(loadPaperWallet().usdcBalance).toBe(44);
  });

  it("aborts on quota failure, reset or mode change and allows retry from the same uncharged snapshot", async () => {
    demoLocks();
    const initial = createInitialPaperWallet();
    const o = buy(initial);
    const fill = settle(o);
    const run = recorded(o, fill);
    let raw: string | null = null;
    const setItem = vi.fn((_key: string, value: string) => { raw = value; })
      .mockImplementationOnce(() => { throw new Error("quota"); });
    vi.stubGlobal("window", { localStorage: { setItem, getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? raw : null } });
    useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: initial, strategyRuns: [] });
    const commit = () => beforeStore.commitDemoStep(initial, fill.wallet, run, "buy");
    expect(await commit()).toBe(false);
    expect(useWorkbenchStore.getState().paperWallet).toBe(initial);
    expect(useWorkbenchStore.getState().strategyRuns).toEqual([]);
    useWorkbenchStore.setState({ tradingMode: "real" });
    expect(await commit()).toBe(false);
    useWorkbenchStore.setState({ tradingMode: "demo" });
    expect(await commit()).toBe(true);
    expect(await beforeStore.resetPaperWalletState(useWorkbenchStore.getState().paperWallet)).toBe(true);
    expect(await commit()).toBe(false);
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(1000);
  });
});

describe("all Demo writers share one snapshot", () => {
  function workspace() {
    const locks = demoLocks();
    const initial = createInitialPaperWallet();
    const order = buy(initial);
    const run = recorded(order, settle(order));
    const other = { ...run, id: "other" };
    const data = new Map([[PAPER_WALLET_STORAGE_KEY,
      JSON.stringify({ ...initial, snapshotVersion: 2, demoRuns: [run, other] })]]);
    const writes: boolean[] = [];
    const setItem = vi.fn((key: string, value: string) => {
      writes.push(locks.held());
      data.set(key, value);
    });
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem } });
    const wallet = loadPaperWallet();
    useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: wallet, strategyRuns: loadStrategyRuns() });
    return { locks, wallet, run, other, setItem, writes, data };
  }

  it("locks run edits, balance changes and reset, and publishes only persisted data", async () => {
    const { locks, wallet, run, writes } = workspace();
    const s = beforeStore;
    expect(await s.upsertStrategyRun({ ...run, titleEn: "Updated" })).toBe(true);
    expect(loadStrategyRuns().find(r => r.id === run.id)?.titleEn).toBe("Updated");
    expect(await s.closeStrategyRun(run.id)).toBe(true);
    expect(await s.upsertStrategyRun(run)).toBe(false); // never reopen a closed run
    expect(loadStrategyRuns().find(r => r.id === run.id)?.status).toBe("closed");
    expect(await s.removeStrategyRun(run.id)).toBe(true);
    expect(await s.setPaperWallet(funded(), wallet)).toBe(true);
    expect(await s.topUpPaperWalletUsdc(2000, useWorkbenchStore.getState().paperWallet)).toBe(true);
    expect(await s.resetPaperWalletState(useWorkbenchStore.getState().paperWallet)).toBe(true);
    expect(writes).toEqual(Array(6).fill(true));
    expect(locks.request.mock.calls.every(([key, opts]) => key === "daneon.demo.wallet" && opts.mode === "exclusive")).toBe(true);
    expect(loadStrategyRuns()).toEqual([]);
    expect(loadPaperWallet().usdcBalance).toBe(1000);
  });

  it.each(["close", "remove", "update"] as const)("refuses a queued %s after another tab buys, even if storage is read again", async action => {
    const { wallet, run, data, setItem } = workspace();
    const before = useWorkbenchStore.getState().strategyRuns;
    const task = action === "close" ? beforeStore.closeStrategyRun(run.id)
      : action === "remove" ? beforeStore.removeStrategyRun(run.id)
      : beforeStore.upsertStrategyRun({ ...run, titleEn: "new" });
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify({ ...funded(), snapshotVersion: 2, demoRuns: before }));
    expect(loadPaperWallet().usdcBalance).toBe(800);
    expect(await task).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().strategyRuns).toBe(before);
    expect(useWorkbenchStore.getState().paperWallet).toBe(wallet);
    expect(loadPaperWallet().trades).toHaveLength(1);
  });

  it.each(["close", "remove"] as const)("rejects a stale buy if another tab wins the %s", async action => {
    const { wallet, run, other, data, setItem } = workspace();
    const pending = beforeStore.setPaperWallet(funded(), wallet);
    const demoRuns = action === "close" ? [{ ...run, status: "closed" }, other] : [other];
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify({ ...wallet, snapshotVersion: 2, demoRuns }));
    expect(await pending).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(loadStrategyRuns()).toEqual(demoRuns);
    expect(loadPaperWallet().usdcBalance).toBe(1000);
  });

  it("keeps run and balance untouched on quota, unavailable lock, mode switch or expired quote", async () => {
    const { run, wallet, setItem, locks } = workspace();
    const runs = useWorkbenchStore.getState().strategyRuns;
    setItem.mockImplementation(() => { throw new Error("quota"); });
    expect(await beforeStore.closeStrategyRun(run.id)).toBe(false);
    expect(await beforeStore.removeStrategyRun(run.id)).toBe(false);
    expect(await beforeStore.upsertStrategyRun({ ...run, titleVi: "Mới" })).toBe(false);
    expect(await beforeStore.removeStrategyRuns(runs.map(r => r.id))).toBe(false);
    expect(setItem).toHaveBeenCalledTimes(4);
    const modeChange = beforeStore.closeStrategyRun(run.id);
    useWorkbenchStore.setState({ tradingMode: "real" });
    expect(await modeChange).toBe(false);
    useWorkbenchStore.setState({ tradingMode: "demo" });
    let fresh = true;
    const expired = beforeStore.setPaperWallet(funded(), wallet, () => fresh);
    fresh = false;
    expect(await expired).toBe(false);
    locks.request.mockRejectedValueOnce(new Error("permission denied"));
    expect(await beforeStore.removeStrategyRun(run.id)).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await beforeStore.closeStrategyRun(run.id)).toBe(false);
    expect(await beforeStore.setPaperWallet(funded(), wallet)).toBe(false);
    expect(setItem).toHaveBeenCalledTimes(4);
    expect(useWorkbenchStore.getState().strategyRuns).toBe(runs);
    expect(loadStrategyRuns()).toEqual(runs);
    expect(useWorkbenchStore.getState().paperWallet).toBe(wallet);
  });

  it("hydrates wallet and runs from one read, then recovers from a stale tab on reload", async () => {
    const { run, data, setItem } = workspace();
    const prior = data.get(PAPER_WALLET_STORAGE_KEY)!;
    const newer = JSON.stringify({ ...funded(), snapshotVersion: 2, demoRuns: [{ ...run, status: "closed" }] });
    let reads = 0;
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? (++reads === 1 ? prior : newer) : null, setItem,
    } });
    beforeStore.hydrateFromStorage();
    const current = useWorkbenchStore.getState();
    expect(reads).toBe(1);
    expect(current.paperWallet.usdcBalance).toBe(1000);
    expect(current.strategyRuns).toHaveLength(2);
    expect(await current.removeStrategyRun(run.id)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().paperWalletUnsaved).toBe(true);
    beforeStore.hydrateFromStorage();
    const reloaded = useWorkbenchStore.getState();
    expect(reloaded.paperWallet.usdcBalance).toBe(800);
    expect(reloaded.strategyRuns).toHaveLength(1);
    expect(reloaded.strategyRuns[0].status).toBe("closed");
    expect(reloaded.paperWalletUnsaved).toBe(false);
  });

  it("does not revive obsolete runs or overwrite a damaged combined snapshot", async () => {
    const { run, data, setItem } = workspace();
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([run]));
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify({ ...funded(), snapshotVersion: 2, demoRuns: null }));
    beforeStore.hydrateFromStorage();
    const state = useWorkbenchStore.getState();
    expect(state.paperWallet.readOnly).toBe(true);
    expect(state.strategyRuns).toEqual([]);
    expect(await state.resetPaperWalletState(state.paperWallet)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each(["old", "missing"] as const)("checks the %s legacy list again inside the migration lock", async mode => {
    const { run, data, wallet, setItem } = workspace();
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(wallet));
    if (mode === "old") data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([run]));
    beforeStore.hydrateFromStorage();
    const state = useWorkbenchStore.getState();
    const pending = state.topUpPaperWalletUsdc(2000, state.paperWallet);
    const newer = JSON.parse(JSON.stringify({ ...run, status: "closed" }));
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([newer]));
    expect(await pending).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().paperWallet).toBe(state.paperWallet);

    beforeStore.hydrateFromStorage();
    const fresh = useWorkbenchStore.getState();
    expect(await fresh.topUpPaperWalletUsdc(2000, fresh.paperWallet)).toBe(true);
    expect(JSON.parse(data.get(PAPER_WALLET_STORAGE_KEY)!)).toMatchObject({
      snapshotVersion: 2, usdcBalance: 2000, demoRuns: [newer],
    });
    // After migration a stale v1 writer can no longer change Demo history.
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([run]));
    expect(await beforeStore.topUpPaperWalletUsdc(3000, useWorkbenchStore.getState().paperWallet)).toBe(true);
    expect(loadStrategyRuns()).toEqual([newer]);
  });

  it.each(["denied", "truncated", "wrong shape", "bad row"] as const)(
    "will not migrate a %s legacy list as an empty wallet history", async reason => {
      const { run, wallet, data, setItem } = workspace();
      data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(wallet));
      const valid = JSON.stringify([run]);
      data.set(STRATEGY_RUNS_STORAGE_KEY, reason === "truncated" ? valid.slice(0, -1)
        : reason === "wrong shape" ? "null" : reason === "bad row" ? JSON.stringify([run, {}]) : valid);
      const original = new Map(data);
      let denied = reason === "denied";
      vi.stubGlobal("window", { localStorage: { setItem, getItem(key: string) {
        if (denied && key === STRATEGY_RUNS_STORAGE_KEY) throw new Error("read denied");
        return data.get(key) ?? null;
      } } });
      beforeStore.hydrateFromStorage();
      denied = false;
      const state = useWorkbenchStore.getState();
      expect(state.paperWallet.readOnly).toBe(true);
      expect(await state.topUpPaperWalletUsdc(2000, state.paperWallet)).toBe(false);
      expect(await state.resetPaperWalletState(state.paperWallet)).toBe(false);
      expect(setItem).not.toHaveBeenCalled();
      expect(data).toEqual(original);

      data.set(STRATEGY_RUNS_STORAGE_KEY, valid);
      beforeStore.hydrateFromStorage();
      expect(await beforeStore.closeStrategyRun(run.id)).toBe(true);
      expect(loadStrategyRuns()[0].status).toBe("closed");
    });

  it.each(["bad step", "mode", "duplicate", "receipt", "status", "step id"] as const)(
    "preserves the original bytes of a damaged v2 snapshot (%s)", async reason => {
      const { run, other, wallet, data, setItem } = workspace();
      const step = other.steps[0];
      const bad = {
        "bad step": { ...other, steps: [{}] },
        mode: { ...other, tradingMode: "real" },
        duplicate: { ...run, status: "closed" },
        receipt: { ...other, steps: [{ ...step, demoReceipt: { changes: [] } }] },
        status: { ...other, status: "unknown" },
        "step id": { ...other, steps: [step, step] },
      }[reason];
      data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify({ ...wallet, snapshotVersion: 2, demoRuns: [run, bad] }));
      const original = new Map(data);
      beforeStore.hydrateFromStorage();
      const state = useWorkbenchStore.getState();
      expect(state.paperWallet.readOnly).toBe(true);
      expect(await state.closeStrategyRun(run.id)).toBe(false);
      expect(await state.topUpPaperWalletUsdc(2000, state.paperWallet)).toBe(false);
      expect(await state.resetPaperWalletState(state.paperWallet)).toBe(false);
      expect(setItem).not.toHaveBeenCalled();
      expect(data).toEqual(original);
    });

  it("keeps v2 Demo independent of a temporarily inaccessible legacy key", async () => {
    const { run, other, data, setItem } = workspace();
    const real = { ...run, id: "real", tradingMode: "real" };
    const old = JSON.stringify([real, { ...run, status: "closed" }]);
    data.set(STRATEGY_RUNS_STORAGE_KEY, old);
    let denied = true;
    vi.stubGlobal("window", { localStorage: { setItem, getItem(key: string) {
      if (denied && key === STRATEGY_RUNS_STORAGE_KEY) throw new Error("read denied");
      return data.get(key) ?? null;
    } } });
    beforeStore.hydrateFromStorage();
    const state = useWorkbenchStore.getState();
    expect(state.strategyRuns).toEqual([run, other]);
    expect(await state.topUpPaperWalletUsdc(2000, state.paperWallet)).toBe(true);
    expect(setItem).toHaveBeenCalledOnce();
    expect(data.get(STRATEGY_RUNS_STORAGE_KEY)).toBe(old);
    denied = false;
    expect(loadStrategyRuns()).toEqual([run, other, real]);
  });

  it("never migrates unobserved legacy runs from an unhydrated tab", async () => {
    const { run, data, setItem } = workspace();
    data.delete(PAPER_WALLET_STORAGE_KEY);
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([run]));
    const initial = createInitialPaperWallet();
    useWorkbenchStore.setState({ paperWallet: initial, strategyRuns: [] });
    expect(await beforeStore.topUpPaperWalletUsdc(2000, initial)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(loadStrategyRuns()).toEqual([run]);
  });

  it("keeps each v2 history when both storage keys are full", async () => {
    const { run, data, wallet } = workspace();
    const demoRuns = Array.from({ length: 40 }, (_, i) => ({ ...run, id: "demo" + i }));
    const live = Array.from({ length: 40 }, (_, i) => ({
      ...run, id: "live" + i, tradingMode: "real", updatedAt: "2026-12-13T00:00:00.000Z",
    }));
    const walletRecord = { ...wallet, snapshotVersion: 2, demoRuns };
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(walletRecord));
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify(live));
    beforeStore.hydrateFromStorage();
    const state = useWorkbenchStore.getState();
    expect(await state.topUpPaperWalletUsdc(2000, state.paperWallet)).toBe(true);
    expect(JSON.parse(data.get(PAPER_WALLET_STORAGE_KEY)!).demoRuns).toEqual(demoRuns);
    expect(await state.upsertStrategyRun({ ...demoRuns[0], titleEn: "Changed" })).toBe(true);
    expect(await state.upsertStrategyRun({ ...run, id: "new" })).toBe(true);
    expect(data.get(STRATEGY_RUNS_STORAGE_KEY)).toBe(JSON.stringify(live));
    const updated = loadStrategyRuns().filter(r => r.tradingMode === "demo");
    expect(updated).toHaveLength(40);
    expect(updated.find(r => r.id === "demo0")?.titleEn).toBe("Changed");
    expect(updated.some(r => r.id === "new")).toBe(true);
    expect(updated.some(r => r.id === "demo39")).toBe(false);

    // A local metadata edit for the other list must not evict any Demo rows, either.
    const saved = data.get(PAPER_WALLET_STORAGE_KEY);
    useWorkbenchStore.setState({ tradingMode: "real" });
    expect(await state.closeStrategyRun("live0")).toBe(true);
    expect(data.get(PAPER_WALLET_STORAGE_KEY)).toBe(saved);
    expect(loadStrategyRuns().filter(r => r.tradingMode === "real")).toHaveLength(40);
    expect(loadStrategyRuns().filter(r => r.tradingMode === "demo")).toEqual(updated);
  });

  it.each(["no wallet", "v1", "v1 mixed at capacity"] as const)(
    "preserves Demo history across a local metadata edit and first combined save (%s)", async scenario => {
      const { data, run } = workspace();
      const live = { ...run, id: "live", tradingMode: "real" as const };
      const demos = scenario === "no wallet" ? [] : [run];
      if (!demos.length) data.delete(PAPER_WALLET_STORAGE_KEY);
      else {
        data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(createInitialPaperWallet()));
        const older = scenario === "v1" ? [] : Array.from({ length: 39 }, (_, i) => ({ ...live, id: "r" + i }));
        data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([...older, ...demos]));
      }
      const walletRaw = data.get(PAPER_WALLET_STORAGE_KEY);
      beforeStore.hydrateFromStorage();
      useWorkbenchStore.setState({ tradingMode: "real" });
      expect(await beforeStore.upsertStrategyRun(live)).toBe(true);
      expect(data.get(PAPER_WALLET_STORAGE_KEY)).toBe(walletRaw);
      expect(loadStrategyRuns().filter(r => r.tradingMode === "demo")).toEqual(demos);
      expect(loadStrategyRuns().find(r => r.id === "live")).toEqual(live);
      expect(loadStrategyRuns().length).toBeLessThanOrEqual(40);
      expect(await beforeStore.closeStrategyRun(live.id)).toBe(true);
      useWorkbenchStore.setState({ tradingMode: "demo" });
      expect(await beforeStore.topUpPaperWalletUsdc(2000, useWorkbenchStore.getState().paperWallet)).toBe(true);
      const snapshot = JSON.parse(data.get(PAPER_WALLET_STORAGE_KEY)!);
      expect(snapshot).toMatchObject({ snapshotVersion: 2, usdcBalance: 2000 });
      expect(JSON.stringify(snapshot.demoRuns)).toBe(JSON.stringify(demos));
      expect(loadStrategyRuns().find(r => r.id === "live")?.status).toBe("closed");
    },
  );

  it.each(["full", "partial", "truncated", "stale", "quota", "discarded", "v2 unreadable history"] as const)(
    "keeps local metadata in memory without reporting an unsafe save (%s)", async scenario => {
      const { run, other, data, setItem } = workspace();
      const real = { ...other, id: "live", tradingMode: "real" as const };
      const existing = { ...real, id: "existing" };
      if (scenario !== "v2 unreadable history") data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(createInitialPaperWallet()));
      data.set(STRATEGY_RUNS_STORAGE_KEY,
        scenario === "truncated" || scenario === "v2 unreadable history" ? "[{" :
        scenario === "full" ? JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ ...run, id: "d" + i }))) :
        JSON.stringify(scenario === "partial" ? [existing, run, { ...other, steps: [{}] }] : [existing, run]));
      beforeStore.hydrateFromStorage();
      useWorkbenchStore.setState({ tradingMode: "real" });
      if (scenario === "stale") data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([existing, { ...run, status: "closed" }]));
      if (scenario === "quota") setItem.mockImplementation(() => { throw new Error("quota"); });
      if (scenario === "discarded") setItem.mockImplementation(() => {});
      const before = [...data];
      expect(await beforeStore.upsertStrategyRun(real)).toBe(false);
      expect(useWorkbenchStore.getState().strategyRuns).toContainEqual(real);
      if (useWorkbenchStore.getState().strategyRuns.some(r => r.id === existing.id)) {
        expect(await beforeStore.removeStrategyRun(existing.id)).toBe(false);
        expect(useWorkbenchStore.getState().strategyRuns).toContainEqual(existing);
      }
      expect([...data]).toEqual(before);
      if (scenario !== "quota" && scenario !== "discarded") expect(setItem).not.toHaveBeenCalled();
    },
  );

  it("does not display an initial deposit when the storage getter is denied on startup", async () => {
    demoLocks();
    const initial = createInitialPaperWallet();
    useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: initial, strategyRuns: [], hydrated: false });
    vi.stubGlobal("window", { get localStorage() { throw new Error("denied"); } });
    beforeStore.hydrateFromStorage();
    const failed = useWorkbenchStore.getState();
    expect(failed.paperWallet).toMatchObject({ readOnly: true, usdcBalance: 0 });
    expect(failed.hydrated).toBe(false);
    const { setItem, data } = workspace();
    const saved = data.get(PAPER_WALLET_STORAGE_KEY);
    expect(await failed.resetPaperWalletState(failed.paperWallet)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    beforeStore.hydrateFromStorage();
    expect(useWorkbenchStore.getState().paperWallet.readOnly).toBeFalsy();
    expect(data.get(PAPER_WALLET_STORAGE_KEY)).toBe(saved);
  });

  it("does not erase a real history row hidden by a duplicate id across separate keys", async () => {
    const { run, other, data, setItem } = workspace();
    const sameId = { ...run, tradingMode: "real" as const };
    const legacy = JSON.stringify([sameId, { ...other, tradingMode: "real", id: "another" }]);
    data.set(STRATEGY_RUNS_STORAGE_KEY, legacy);
    beforeStore.hydrateFromStorage();
    useWorkbenchStore.setState({ tradingMode: "real" });
    expect(await beforeStore.closeStrategyRun("another")).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(data.get(STRATEGY_RUNS_STORAGE_KEY)).toBe(legacy);
    expect(useWorkbenchStore.getState().strategyRuns.find(r => r.id === "another")).toEqual({
      ...other, tradingMode: "real", id: "another",
    });
  });

  it("keeps an intact separate real history usable while Demo recovery is partial", async () => {
    const { data, run } = workspace();
    const damaged = JSON.stringify({ ...createInitialPaperWallet(), snapshotVersion: 2, demoRuns: [run, {}] });
    data.set(PAPER_WALLET_STORAGE_KEY, damaged);
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([{ ...run, id: "live", tradingMode: "real" }]));
    beforeStore.hydrateFromStorage();
    useWorkbenchStore.setState({ tradingMode: "real" });
    expect(useWorkbenchStore.getState().paperWallet.readOnly).toBe(true);
    expect(await beforeStore.closeStrategyRun("live")).toBe(true);
    expect(data.get(PAPER_WALLET_STORAGE_KEY)).toBe(damaged);
    expect(loadStrategyRuns().find(r => r.id === "live")?.status).toBe("closed");
  });

  it("rejects a malformed step receipt before it can poison a valid snapshot", async () => {
    const { run, setItem } = workspace();
    const invalid = { ...run, steps: [{ ...run.steps[0], demoReceipt: { changes: [] } }] };
    expect(await beforeStore.upsertStrategyRun(invalid)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(loadPaperWallet().readOnly).toBeFalsy();
  });

  it("refuses a write that storage did not retain, without publishing a new balance", async () => {
    const { wallet, setItem } = workspace();
    setItem.mockImplementationOnce(() => {});
    expect(await beforeStore.setPaperWallet(funded(), wallet)).toBe(false);
    expect(useWorkbenchStore.getState().paperWallet).toBe(wallet);
    expect(loadPaperWallet().usdcBalance).toBe(1000);
  });

  it("persists a multi-run reset in one write and rejects stale updates queued behind a close", async () => {
    const { run, other, setItem } = workspace();
    const results = await Promise.all([
      beforeStore.closeStrategyRun(run.id),
      beforeStore.upsertStrategyRun({ ...run, titleVi: "Mới" }),
    ]);
    expect(results).toEqual([true, false]);
    expect(await beforeStore.removeStrategyRuns([run.id, other.id])).toBe(true);
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(loadStrategyRuns()).toEqual([]);
  });
});
