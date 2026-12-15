import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import { DEMO_KAMINO_COLLATERAL_PREFIX, DEMO_LP_PREFIX } from "../demo/positions";
import { reconcilesReceipt } from "../demo/reconcile";
import { demoTokenQuantity } from "../demo/run";
import { settleDemoStep, type DemoOrder } from "../demo/settle";
import { buildExecutionFlowFromGenUi, type ExecutionStepSpec } from "../execution-flow";
import { scenarioStepIds } from "../execution-policy";
import type { GatheredEvidence } from "../genui/types";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import {
  createInitialPaperWallet,
  depositDemoSol,
  depositPaperUsdc,
  executePaperAssetSwap,
  executePaperBuy,
  type PaperWalletState,
} from "../paper-wallet";
import {
  computeClmmDepositPreview,
  PROTOCOL_PROGRAM_IDS,
  type ProtocolSimulateResponse,
} from "../protocol-simulate";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "../solana-assets";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { validateStrategyIR } from "../strategy-ir/validator";
import {
  applyStepUpdateToStrategyRun,
  buildInitialStrategyRun,
  type StrategyRunRecord,
} from "../strategy-runs";
import type { SolanaPool } from "../types";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const timestamp = new Date().toISOString();
const sol: SolanaPool = {
  ...SOL_POOL,
  priceUsd: 100,
  quotePriceUsd: 1,
  clmmObservation: {
    source: "solana-rpc",
    venue: "orca",
    address: SOL_POOL.address,
    baseMint: SOL_POOL.baseMint,
    quoteMint: SOL_POOL.quoteMint,
    observedAt: Date.now(),
    slot: 44,
  },
};
const UNLISTED_ZERO_DEC_MINT = "Un1istedZeroDecMint111111111111111111111111";
const UNLISTED_TWO_DEC_MINT = "Un1istedTwoDecMint1111111111111111111111111";
const UNLISTED_MISMATCH_MINT = "Un1istedMismatchMint11111111111111111111111";

function market(...pools: SolanaPool[]): GatheredEvidence {
  return { pools, primaryPool: pools[0], risk: null, jupiter: null, volatility: null };
}

function compile(
  legs: unknown[],
  evidence: GatheredEvidence,
  capitalAmount = 1_000,
) {
  const validated = validateStrategyIR({
    mode: "strategy",
    locale: "en",
    capital: { amount: capitalAmount, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    leverageAllowed: true,
    legs,
  });
  if (!validated.ir) throw new Error(validated.errors.join(", "));
  const compiled = compileStrategyIR(validated.ir, evidence);
  expect(compiled.spec.mathAudit?.verified).toBe(true);
  return compiled;
}

function step(overrides: Partial<ExecutionStepSpec>): ExecutionStepSpec {
  return {
    id: "step_1",
    stepNumber: 1,
    protocol: "jupiter",
    actionKind: "buy",
    amountUsd: 475.58,
    inputMint: USDC_MINT,
    inputSymbol: "USDC",
    outputMint: SOL_MINT,
    outputSymbol: "SOL",
    titleVi: "Mua",
    titleEn: "Buy",
    subtitleVi: "",
    subtitleEn: "",
    deepLinkUrl: "https://jup.ag/",
    deepLinkLabel: "Jupiter",
    ...overrides,
  };
}

function runFor(steps: ExecutionStepSpec[], id = "demo"): StrategyRunRecord {
  return buildInitialStrategyRun({
    id,
    executionMode: "batch",
    tradingMode: "demo",
    entryPriceUsd: sol.priceUsd,
    nowIso: timestamp,
    resolvedAmounts: {},
    config: {
      steps,
      titleVi: "Demo",
      titleEn: "Demo",
      baseSymbol: "SOL",
      baseMint: SOL_MINT,
      poolAddress: sol.address,
    },
  });
}

function order(
  wallet: PaperWalletState,
  s: ExecutionStepSpec,
  inAmountUi: number,
  outAmountUi: number,
  run: StrategyRunRecord | null = null,
  simOverrides: Partial<ProtocolSimulateResponse> = {},
  tokenQtyOverride?: number,
): DemoOrder {
  if (s.protocol === "solana-audit" || s.protocol === "reserve") {
    throw new Error("No settlement for local steps");
  }
  const program = PROTOCOL_PROGRAM_IDS[s.protocol];
  const sim: ProtocolSimulateResponse = {
    ok: true,
    protocol: s.protocol,
    protocolLabel: program.label,
    slot: 12,
    unitsConsumed: 300,
    priceImpactPct: null,
    inputMint: s.inputMint,
    outputMint: s.outputMint,
    inputDecimals: KNOWN_MINT_DECIMALS[s.inputMint],
    outputDecimals: KNOWN_MINT_DECIMALS[s.outputMint],
    inAmountUi,
    outAmountUi,
    outSymbol: s.outputSymbol,
    simulationMode: "public-dry-run",
    simulatedSigner: PUBLIC_DRY_RUN_SIGNER,
    verificationScope: "bpf-tx-simulation",
    programIdsInvoked: [program.programId],
    programsInvoked: [],
    routeLabels: [program.label],
    logs: [],
    verifiedProgramId: program.programId,
    verifiedProgramName: program.label,
    summaryVi: "",
    summaryEn: "",
    warningVi: null,
    warningEn: null,
    deepLinkUrl: s.deepLinkUrl,
    deepLinkLabel: s.deepLinkLabel,
    solscanUrl: "",
    latencyMs: 0,
    rpcEndpointLabel: "",
    ...simOverrides,
  };
  return {
    wallet,
    step: s,
    sim,
    tokenQty: tokenQtyOverride !== undefined ? tokenQtyOverride : demoTokenQuantity(s, s, run),
    amountUsd: s.amountUsd,
    timestamp,
    run,
    runId: run?.id ?? "demo",
  };
}

function settle(o: DemoOrder) {
  const result = settleDemoStep(o);
  if (!result.ok) throw new Error(result.en);
  return result;
}

function execute(o: DemoOrder) {
  if (!o.run) throw new Error("Missing Demo run");
  const result = settle(o);
  const run = applyStepUpdateToStrategyRun(
    o.run,
    o.step.id,
    { state: "executed", amountUsd: result.bookedUsd, demoReceipt: result.receipt },
    { nowIso: timestamp },
  );
  return { ...result, run };
}

describe("B01 · LP booked value matches actual floored transferred assets", () => {
  const poolAddr = "pool-unlisted-clmm";
  const account = {
    address: poolAddr,
    executable: false,
    label: "Orca",
    owner: PROTOCOL_PROGRAM_IDS.orca.programId,
  };

  it("books 854.42 USD (not 936.464285 USD) when a 0-decimal base leg floors from 3.7458 to 3 tokens", () => {
    const prep = step({
      id: "prep_0",
      fundingSource: "lp-prep",
      feedsLpStepId: "lp_0",
      amountUsd: 475.58,
      outputMint: UNLISTED_ZERO_DEC_MINT,
      outputSymbol: "ZERO",
    });
    const lp = step({
      id: "lp_0",
      stepNumber: 2,
      protocol: "orca",
      actionKind: "lp-deposit",
      poolAddress: poolAddr,
      inputMint: UNLISTED_ZERO_DEC_MINT,
      inputSymbol: "ZERO",
      outputMint: UNLISTED_ZERO_DEC_MINT,
      outputSymbol: "ZERO/USDC",
      secondaryInputMint: USDC_MINT,
      secondaryInputSymbol: "USDC",
      amountUsd: 1_000,
      dependsOnStepId: prep.id,
      fundingSource: "wallet",
    });

    const initial = createInitialPaperWallet();
    const prepFill = execute(
      order(initial, prep, 475.58, 4, runFor([prep, lp], "run-b01-0"), {
        inputDecimals: 6,
        outputDecimals: 0,
      }),
    );
    expect(prepFill.wallet.usdcBalance).toBe(524.42);
    expect(prepFill.wallet.positions[UNLISTED_ZERO_DEC_MINT]).toMatchObject({
      amount: 4,
      decimals: 0,
    });

    // Modeled split at 110 USD/token: 4 * 110 + 560 = 1000 USD
    const split = {
      poolOwnerProgram: account.owner,
      poolVerifiedOnChain: true,
      baseTokenAmount: 4,
      baseSymbol: "ZERO",
      quoteUsdAmount: 560,
      lowerPriceUsd: 99,
      upperPriceUsd: 121,
    };

    const depositOrder = order(
      prepFill.wallet,
      lp,
      split.baseTokenAmount,
      split.baseTokenAmount,
      prepFill.run,
      {
        outputMint: USDC_MINT,
        verifiedAccounts: [account],
        lpDepositSplit: split,
      },
    );

    const res = settle(depositOrder);
    const lpBaseKey = `${DEMO_LP_PREFIX}orca:inventory:${poolAddr}:${UNLISTED_ZERO_DEC_MINT}`;
    const lpQuoteKey = `${DEMO_LP_PREFIX}orca:inventory:${poolAddr}:${USDC_MINT}`;

    expect(res.wallet.positions[lpBaseKey].amount).toBe(3);
    expect(res.wallet.positions[lpQuoteKey].amount).toBe(524.42);
    // Exact value at the split's modeled price (110 USD): 3 * 110 + 524.42 = 854.42
    expect(res.bookedUsd).toBe(854.42);
    expect(res.wallet.positions[lpBaseKey].lpPrincipalUsd).toBe(854.42);
    expect(res.wallet.trades[0].notionalUsd).toBe(854.42);
    // Conservation & non-negativity
    expect(res.wallet.usdcBalance).toBe(0);
    expect(res.wallet.positions[UNLISTED_ZERO_DEC_MINT].amount).toBe(1);
    expect(reconcilesReceipt(res.before, res.wallet, res.receipt)).toBe(true);

    // Full withdrawal at bookedUsd returns the exact 3 tokens and 524.42 USDC
    const withdraw = settle(
      order(
        res.wallet,
        { ...lp, id: "lp_0_out", actionKind: "lp-withdraw", amountUsd: res.bookedUsd, dependsOnStepId: undefined },
        3,
        3,
        null,
        { outputMint: USDC_MINT, verifiedAccounts: [account] },
      ),
    );
    expect(withdraw.wallet.usdcBalance).toBe(524.42);
    expect(withdraw.wallet.positions[UNLISTED_ZERO_DEC_MINT].amount).toBe(4);
  });

  it("books 998.52 USD (not 999.275914 USD) when a 2-decimal base leg floors from 4.3168 to 4.31", () => {
    const prep = step({
      id: "prep_2",
      fundingSource: "lp-prep",
      feedsLpStepId: "lp_2",
      amountUsd: 475.58,
      outputMint: UNLISTED_TWO_DEC_MINT,
      outputSymbol: "TWO",
    });
    const lp = step({
      id: "lp_2",
      stepNumber: 2,
      protocol: "orca",
      actionKind: "lp-deposit",
      poolAddress: poolAddr,
      inputMint: UNLISTED_TWO_DEC_MINT,
      inputSymbol: "TWO",
      outputMint: UNLISTED_TWO_DEC_MINT,
      outputSymbol: "TWO/USDC",
      secondaryInputMint: USDC_MINT,
      secondaryInputSymbol: "USDC",
      amountUsd: 1_000,
      dependsOnStepId: prep.id,
      fundingSource: "wallet",
    });

    const prepFill = execute(
      order(createInitialPaperWallet(), prep, 475.58, 4.32, runFor([prep, lp], "run-b01-2"), {
        inputDecimals: 6,
        outputDecimals: 2,
      }),
    );
    // 4.32 * 110 + 524.8 = 475.2 + 524.8 = 1000
    const split = {
      poolOwnerProgram: account.owner,
      poolVerifiedOnChain: true,
      baseTokenAmount: 4.32,
      baseSymbol: "TWO",
      quoteUsdAmount: 524.8,
      lowerPriceUsd: 99,
      upperPriceUsd: 121,
    };

    const res = settle(
      order(prepFill.wallet, lp, split.baseTokenAmount, split.baseTokenAmount, prepFill.run, {
        outputMint: USDC_MINT,
        verifiedAccounts: [account],
        lpDepositSplit: split,
      }),
    );
    const lpBaseKey = `${DEMO_LP_PREFIX}orca:inventory:${poolAddr}:${UNLISTED_TWO_DEC_MINT}`;

    expect(res.wallet.positions[lpBaseKey].amount).toBe(4.31);
    expect(res.bookedUsd).toBe(998.52);
    expect(res.wallet.positions[lpBaseKey].lpPrincipalUsd).toBe(998.52);
    expect(res.wallet.trades[0].notionalUsd).toBe(998.52);
    expect(res.wallet.positions[UNLISTED_TWO_DEC_MINT].amount).toBe(0.01);
  });
});

describe("B02 · Conditional repay targets only its originating run and debt step", () => {
  it("refuses to let run B's executed reserve repay run A's open loan when run B's borrow is pending", () => {
    // Run A opens a 1000 USDC loan locking 25 SOL
    const borrowA = step({
      id: "loan_a",
      protocol: "kamino",
      actionKind: "kamino-borrow",
      amountUsd: 1_000,
      inputMint: SOL_MINT,
      inputSymbol: "SOL",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
    });
    const walletWithSol = depositDemoSol(createInitialPaperWallet(), 25, sol);
    const runA = execute(order(walletWithSol, borrowA, 25, 1_000, runFor([borrowA], "run-A")));
    const debtKeyA = runA.receipt.debtKey!;
    expect(runA.wallet.positions[debtKeyA].amount).toBe(1_000);

    // Run B compiled through IR -> ExecutionFlow: 80% stake -> 40% LTV debt, 20% reserve -> repay debt
    const { spec } = compile(
      [
        {
          id: "stake",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 80 },
        },
        {
          id: "debt",
          kind: "borrow",
          protocol: "kamino",
          collateralLegId: "stake",
          borrowAsset: "USDC",
          ltvPct: 40,
          borrowAprPct: 0,
          liquidationThresholdPct: 80,
        },
        {
          id: "reserve",
          kind: "reserve",
          asset: "USDC",
          funding: { source: "wallet", weightPct: 20 },
        },
        {
          id: "repay_debt",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: -25,
          direction: "drop",
          action: "repay",
          sourceLegId: "reserve",
          targetLegId: "debt",
        },
      ],
      market(sol),
    );
    const flow = buildExecutionFlowFromGenUi({
      pool: sol,
      genUiNode: {
        id: "node-b",
        title: "Run B",
        kind: "genui-app",
        collapsed: false,
        poolAddress: sol.address,
        params: DEFAULT_NODE_PARAMS,
        genUiApp: spec,
        genUiValues: { shockPct: -25 },
      },
    });
    const loanB = flow.steps.find((s) => s.actionKind === "kamino-collateral")!;
    const reserveB = flow.steps.find((s) => s.actionKind === "hold")!;
    const repayB = flow.steps.find((s) => s.actionKind === "kamino-repay")!;

    // Conditional repay remains a scenario-only step in execution policy
    expect(scenarioStepIds(flow).has(repayB.id)).toBe(true);

    // Mark ONLY reserveB executed in run B; loanB remains pending
    const runB = applyStepUpdateToStrategyRun(runFor(flow.steps, "run-B"), reserveB.id, {
      state: "executed",
    });

    const attempt = settleDemoStep(order(runA.wallet, repayB, 200, 200, runB));
    expect(attempt.ok).toBe(false);
    // Compiled repay explicitly carries its target borrow step ID
    expect(repayB.repayTargetStepId).toBe(loanB.id);
    // Run A's loan and 25 SOL collateral are completely untouched
    expect(runA.wallet.positions[debtKeyA].amount).toBe(1_000);
    const collateralA = Object.values(runA.wallet.positions).find((p) =>
      p.mint.startsWith(DEMO_KAMINO_COLLATERAL_PREFIX),
    );
    expect(collateralA?.amount).toBe(25);

    // Even a legacy repay step without repayTargetStepId running inside run B must NOT touch run A's loan
    const legacyRepay = { ...repayB, repayTargetStepId: undefined };
    expect(settleDemoStep(order(runA.wallet, legacyRepay, 200, 200, runB)).ok).toBe(false);
  });

  it("repays the exact targeted loan when a single run has two open Kamino loans", () => {
    const { spec } = compile(
      [
        {
          id: "stake_a",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 40 },
        },
        {
          id: "debt_a",
          kind: "borrow",
          protocol: "kamino",
          collateralLegId: "stake_a",
          borrowAsset: "USDC",
          ltvPct: 40,
          borrowAprPct: 0,
          liquidationThresholdPct: 80,
        },
        {
          id: "stake_b",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 40 },
        },
        {
          id: "debt_b",
          kind: "borrow",
          protocol: "kamino",
          collateralLegId: "stake_b",
          borrowAsset: "USDC",
          ltvPct: 40,
          borrowAprPct: 0,
          liquidationThresholdPct: 80,
        },
        {
          id: "reserve",
          kind: "reserve",
          asset: "USDC",
          funding: { source: "wallet", weightPct: 20 },
        },
        {
          id: "repay_a",
          kind: "conditional-trigger",
          watchAsset: "SOL",
          triggerPct: -25,
          direction: "drop",
          action: "repay",
          sourceLegId: "reserve",
          targetLegId: "debt_a",
        },
      ],
      market(sol),
    );
    const flow = buildExecutionFlowFromGenUi({
      pool: sol,
      genUiNode: {
        id: "node-two-loans",
        title: "Two Loans",
        kind: "genui-app",
        collapsed: false,
        poolAddress: sol.address,
        params: DEFAULT_NODE_PARAMS,
        genUiApp: spec,
        genUiValues: { shockPct: -25 },
      },
    });
    const buySteps = flow.steps.filter((s) => s.actionKind === "buy");
    const stakeSteps = flow.steps.filter((s) => s.actionKind === "stake");
    const borrowSteps = flow.steps.filter((s) => s.actionKind === "kamino-collateral");
    const reserveStep = flow.steps.find((s) => s.actionKind === "hold")!;
    const repayStep = flow.steps.find((s) => s.actionKind === "kamino-repay")!;

    expect(borrowSteps).toHaveLength(2);
    expect(repayStep.repayTargetStepId).toBe(borrowSteps[0].id);

    let wallet = createInitialPaperWallet();
    let run = runFor(flow.steps, "run-two-loans");
    for (const b of buySteps) {
      const r = execute(order(wallet, b, 400, 4, run));
      wallet = r.wallet;
      run = r.run;
    }
    for (const st of stakeSteps) {
      const r = execute(order(wallet, st, 4, 3.2, run));
      wallet = r.wallet;
      run = r.run;
    }
    const loanA = execute(order(wallet, borrowSteps[0], 3.2, 160, run));
    const loanB = execute(order(loanA.wallet, borrowSteps[1], 3.2, 160, loanA.run));
    const readyRun = applyStepUpdateToStrategyRun(loanB.run, reserveStep.id, { state: "executed" });

    // Repay 160 USDC targets ONLY debt_a, leaving debt_b at 160 USDC
    const paid = execute(order(loanB.wallet, repayStep, 160, 160, readyRun));
    expect(paid.wallet.positions[loanA.receipt.debtKey!]).toBeUndefined();
    expect(paid.wallet.positions[loanB.receipt.debtKey!].amount).toBe(160);
  });
});

describe("B03 · Borrow-funded supply cannot spend past remaining loan credit", () => {
  it("blocks supply exceeding remaining credit after partial repay, after full payoff, and isolates two loans", () => {
    const { spec } = compile(
      [
        { id: "spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        {
          id: "debt",
          kind: "borrow",
          protocol: "kamino",
          collateralLegId: "spot",
          borrowAsset: "USDC",
          ltvPct: 40,
          borrowAprPct: 0,
          liquidationThresholdPct: 80,
        },
        {
          id: "sup",
          kind: "supply",
          protocol: "kamino",
          asset: "USDC",
          funding: { source: "leg", legId: "debt", sharePct: 100 },
        },
      ],
      market(sol),
      1_000,
    );
    const flow = buildExecutionFlowFromGenUi({
      pool: sol,
      genUiNode: {
        id: "node-b03",
        title: "Borrow Supply",
        kind: "genui-app",
        collapsed: false,
        poolAddress: sol.address,
        params: DEFAULT_NODE_PARAMS,
        genUiApp: spec,
      },
    });
    const buyStep = flow.steps.find((s) => s.actionKind === "buy")!;
    const borrowStep = flow.steps.find((s) => s.actionKind === "kamino-collateral")!;
    const supplyStep = flow.steps.find((s) => s.actionKind === "kamino-supply")!;

    // Wallet starts with 1300 USDC (1000 for strategy + 300 spare cash)
    const startWallet = depositPaperUsdc(createInitialPaperWallet(), 300);
    const bought = execute(order(startWallet, buyStep, 1_000, 10, runFor(flow.steps, "run-b03")));
    const borrowed = execute(order(bought.wallet, borrowStep, 10, 400, bought.run));
    expect(borrowed.wallet.usdcBalance).toBe(700);
    expect(borrowed.wallet.positions[borrowed.receipt.debtKey!].amount).toBe(400);

    // Repay 100 USDC on the exact loan: cash = 600, outstanding debt = 300
    const repay100 = step({
      id: "repay_100",
      protocol: "kamino",
      actionKind: "kamino-repay",
      amountUsd: 100,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
    });
    const afterRepay100 = settle(order(borrowed.wallet, repay100, 100, 100));
    expect(afterRepay100.wallet.usdcBalance).toBe(600);
    expect(afterRepay100.wallet.positions[borrowed.receipt.debtKey!].amount).toBe(300);

    // Attempting to supply 400 USDC (full original borrow) MUST FAIL (both compiled "borrowed" AND legacy "prior-step")
    expect(
      settleDemoStep(order(afterRepay100.wallet, supplyStep, 400, 400, borrowed.run)).ok,
    ).toBe(false);
    // Compiler must tag borrow-funded supply as "borrowed"
    expect(supplyStep.fundingSource).toBe("borrowed");
    const legacyPriorStepSupply = { ...supplyStep, fundingSource: "prior-step" as const };
    expect(
      settleDemoStep(order(afterRepay100.wallet, legacyPriorStepSupply, 400, 400, borrowed.run)).ok,
    ).toBe(false);

    // Supplying the remaining 300 USDC succeeds and records borrowedFrom + borrowedSpent
    const supply300 = { ...legacyPriorStepSupply, amountUsd: 300 };
    const supplied = execute(order(afterRepay100.wallet, supply300, 300, 300, borrowed.run));
    expect(supplied.receipt.borrowedFrom).toBe(borrowStep.id);
    expect(supplied.receipt.borrowedSpent).toBe(300);
    expect(supplied.wallet.usdcBalance).toBe(300); // spare cash untouched

    // Attempting to spend 1 more USDC from the exhausted loan fails
    const extraSupply = { ...supplyStep, id: "sup_extra", amountUsd: 1 };
    expect(
      settleDemoStep(order(supplied.wallet, extraSupply, 1, 1, supplied.run)).ok,
    ).toBe(false);

    // After full payoff (tất toán) of the 400 USDC loan, even 100 USDC supply from that borrow MUST fail
    const repaidAll = settle(order(borrowed.wallet, { ...repay100, amountUsd: 400 }, 400, 400));
    expect(repaidAll.wallet.positions[borrowed.receipt.debtKey!]).toBeUndefined();
    expect(
      settleDemoStep(order(repaidAll.wallet, { ...supplyStep, amountUsd: 100 }, 100, 100, borrowed.run)).ok,
    ).toBe(false);
    expect(
      settleDemoStep(
        order(repaidAll.wallet, { ...legacyPriorStepSupply, amountUsd: 100 }, 100, 100, borrowed.run),
      ).ok,
    ).toBe(false);
  });

  it("tracks remaining loan credit independently across two open loans in the same run", () => {
    const loan1Step = step({
      id: "loan_1",
      protocol: "kamino",
      actionKind: "kamino-borrow",
      amountUsd: 400,
      inputMint: SOL_MINT,
      inputSymbol: "SOL",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
    });
    const loan2Step = step({
      id: "loan_2",
      stepNumber: 2,
      protocol: "kamino",
      actionKind: "kamino-borrow",
      amountUsd: 400,
      inputMint: SOL_MINT,
      inputSymbol: "SOL",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
    });
    const sup1 = step({
      id: "sup_1",
      stepNumber: 3,
      protocol: "kamino",
      actionKind: "kamino-supply",
      amountUsd: 400,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: USDC_MINT,
      outputSymbol: "kUSDC",
      fundingSource: "prior-step",
      dependsOnStepId: "loan_1",
      dependsOnStepIds: ["loan_1"],
    });
    const sup2 = step({
      ...sup1,
      id: "sup_2",
      stepNumber: 4,
      dependsOnStepId: "loan_2",
      dependsOnStepIds: ["loan_2"],
    });

    const w0 = depositDemoSol(createInitialPaperWallet(), 20, sol);
    const r1 = execute(order(w0, loan1Step, 10, 400, runFor([loan1Step, loan2Step, sup1, sup2], "run-2l")));
    const r2 = execute(order(r1.wallet, loan2Step, 10, 400, r1.run));

    // Repay 100 USDC on loan_1 specifically
    const repayLoan1 = step({
      id: "repay_l1",
      protocol: "kamino",
      actionKind: "kamino-repay",
      amountUsd: 100,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
      repayTargetStepId: "loan_1",
    });
    const afterRepay = settle(order(r2.wallet, repayLoan1, 100, 100, r2.run));
    expect(afterRepay.wallet.positions[r1.receipt.debtKey!].amount).toBe(300);
    expect(afterRepay.wallet.positions[r2.receipt.debtKey!].amount).toBe(400);

    // sup_1 (backed by loan_1) cannot spend 400, only <= 300
    expect(settleDemoStep(order(afterRepay.wallet, sup1, 400, 400, r2.run)).ok).toBe(false);
    // sup_2 (backed by loan_2) can still spend its full 400
    const s2 = execute(order(afterRepay.wallet, sup2, 400, 400, r2.run));
    expect(s2.receipt.borrowedFrom).toBe("loan_2");
    expect(s2.receipt.borrowedSpent).toBe(400);
    // And sup_1 can spend 300 from loan_1
    const s1 = execute(order(s2.wallet, { ...sup1, amountUsd: 300 }, 300, 300, s2.run));
    expect(s1.receipt.borrowedFrom).toBe("loan_1");
    expect(s1.receipt.borrowedSpent).toBe(300);
  });
});

describe("M08 · LP with two Jupiter parents selects the prep receipt and honors per-leg remaining caps", () => {
  it("succeeds and preserves spare USDC/SOL when 1000 USDC -> 10 SOL -> prep 520 USDC -> LP runs with spare balances", () => {
    const { spec } = compile(
      [
        { id: "spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        {
          id: "lp",
          kind: "clmm-lp",
          dex: "orca",
          baseAsset: "SOL",
          quoteAsset: "USDC",
          lowerPct: 10,
          upperPct: 10,
          funding: { source: "leg", legId: "spot", sharePct: 100 },
        },
      ],
      market(sol),
      1_000,
    );
    const flow = buildExecutionFlowFromGenUi({
      pool: sol,
      genUiNode: {
        id: "node-m08",
        title: "Spot to LP",
        kind: "genui-app",
        collapsed: false,
        poolAddress: sol.address,
        params: DEFAULT_NODE_PARAMS,
        genUiApp: spec,
      },
    });
    const buySol = flow.steps.find((s) => s.id === "step_spot")!;
    const prepSell = flow.steps.find((s) => s.feedsLpStepId === "step_lp")!;
    const lpDeposit = flow.steps.find((s) => s.id === "step_lp")!;

    expect(buySol.protocol).toBe("jupiter");
    expect(prepSell.protocol).toBe("jupiter");
    expect(lpDeposit.dependsOnStepIds).toContain(buySol.id);
    expect(lpDeposit.dependsOnStepIds).toContain(prepSell.id);

    // Wallet has 1010 USDC (+10 spare USDC) AND 5 spare SOL
    const startWallet = depositDemoSol(depositPaperUsdc(createInitialPaperWallet(), 10), 5, sol);
    const run0 = runFor(flow.steps, "run-m08");
    const bought = execute(order(startWallet, buySol, 1_000, 10, run0));
    // Prep sells 5.2442 SOL for 520 USDC (short vs modeled 524.4205 USDC)
    const prepped = execute(
      order(bought.wallet, { ...prepSell, amountUsd: 524.42 }, 5.2442, 520, bought.run, {}, 5.2442),
    );
    expect(prepped.wallet.usdcBalance).toBe(530); // 520 from prep + 10 spare USDC
    expect(prepped.wallet.positions[SOL_MINT].amount).toBe(9.7558); // 4.7558 remaining from spot + 5 spare SOL

    const split = computeClmmDepositPreview(1_000, 100, 10, "SOL", {
      poolVerifiedOnChain: true,
      baseDecimals: 9,
    });
    expect(split).toMatchObject({ baseTokenAmount: 4.755795, quoteUsdAmount: 524.4205 });
    const account = {
      address: sol.address,
      executable: false,
      label: "Orca",
      owner: PROTOCOL_PROGRAM_IDS.orca.programId,
    };

    const lpResult = settle(
      order(
        prepped.wallet,
        { ...lpDeposit, amountUsd: 1_000 },
        split.baseTokenAmount,
        split.baseTokenAmount,
        prepped.run,
        {
          outputMint: USDC_MINT,
          verifiedAccounts: [account],
          lpDepositSplit: split,
        },
      ),
    );

    const expectedScale = new Decimal(520).div(split.quoteUsdAmount);
    expect(lpResult.receipt.lpScale).toBeCloseTo(expectedScale.toNumber(), 12);
    // Spare 10 USDC is untouched; LP consumes exactly 520 USDC from prepSell
    expect(lpResult.wallet.usdcBalance).toBe(10);
    expect(lpResult.receipt.consumed).toEqual(
      expect.arrayContaining([
        { stepId: prepSell.id, mint: USDC_MINT, quantity: 520 },
      ]),
    );
    const consumedSol = lpResult.receipt.consumed?.find((c) => c.mint === SOL_MINT);
    expect(consumedSol?.stepId).toBe(buySol.id);
    expect(consumedSol!.quantity).toBeLessThanOrEqual(4.7558);
    // Spare 5 SOL is strictly preserved
    expect(lpResult.wallet.positions[SOL_MINT].amount).toBeGreaterThanOrEqual(5);
    expect(reconcilesReceipt(lpResult.before, lpResult.wallet, lpResult.receipt)).toBe(true);
  });
});

describe("M09 · Reject merging unlisted tokens when existing decimals disagree with verified simulation", () => {
  it("refuses token-to-token swap and USDC buy when existing position has 6 decimals vs simulated 9 decimals", () => {
    const withSol = depositDemoSol(createInitialPaperWallet(), 2, sol);
    const withLegacyU = executePaperBuy(withSol, {
      mint: UNLISTED_MISMATCH_MINT,
      symbol: "U",
      decimals: 6,
      usdcSpent: 20,
      tokenReceived: 10,
      timestamp,
    });
    expect(withLegacyU.ok).toBe(true);
    const wallet = withLegacyU.state;
    expect(wallet.positions[UNLISTED_MISMATCH_MINT]).toMatchObject({ amount: 10, decimals: 6 });

    // 1. Direct executePaperAssetSwap rejects mismatch without modifying quantity or decimals
    const directSwap = executePaperAssetSwap(wallet, {
      fromMint: SOL_MINT,
      fromSymbol: "SOL",
      fromAmount: 1,
      toMint: UNLISTED_MISMATCH_MINT,
      toSymbol: "U",
      toDecimals: 9,
      toAmount: 100,
      notionalUsd: 100,
      timestamp,
    });
    expect(directSwap.ok).toBe(false);
    expect(directSwap.state).toEqual(wallet);

    // 2. Direct executePaperBuy rejects mismatch too
    const directBuy = executePaperBuy(wallet, {
      mint: UNLISTED_MISMATCH_MINT,
      symbol: "U",
      decimals: 9,
      usdcSpent: 100,
      tokenReceived: 100,
      timestamp,
    });
    expect(directBuy.ok).toBe(false);
    expect(directBuy.state).toEqual(wallet);

    // 3. settleDemoStep (SOL -> U with outputDecimals: 9) rejects cleanly
    const swapStep = step({
      id: "swap_u",
      protocol: "jupiter",
      actionKind: "buy",
      amountUsd: 100,
      inputMint: SOL_MINT,
      inputSymbol: "SOL",
      outputMint: UNLISTED_MISMATCH_MINT,
      outputSymbol: "U",
      tokenAmountUi: 1,
    });
    const settleRes = settleDemoStep(
      order(wallet, swapStep, 1, 100, null, { inputDecimals: 9, outputDecimals: 9 }, 1),
    );
    expect(settleRes.ok).toBe(false);

    // 4. Control: matching 9 decimals merges cleanly and subsequent sell with inputDecimals 9 succeeds
    const matchingWallet = executePaperBuy(withSol, {
      mint: UNLISTED_MISMATCH_MINT,
      symbol: "U",
      decimals: 9,
      usdcSpent: 20,
      tokenReceived: 10,
      timestamp,
    }).state;
    const merged = settle(
      order(matchingWallet, swapStep, 1, 100, null, { inputDecimals: 9, outputDecimals: 9 }, 1),
    );
    expect(merged.wallet.positions[UNLISTED_MISMATCH_MINT]).toMatchObject({ amount: 110, decimals: 9 });

    const sellStep = step({
      id: "sell_u",
      protocol: "jupiter",
      actionKind: "sell",
      amountUsd: 100,
      inputMint: UNLISTED_MISMATCH_MINT,
      inputSymbol: "U",
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
      tokenAmountUi: 100,
    });
    const sold = settle(
      order(merged.wallet, sellStep, 100, 100, null, { inputDecimals: 9, outputDecimals: 6 }, 100),
    );
    expect(sold.wallet.positions[UNLISTED_MISMATCH_MINT]).toMatchObject({ amount: 10, decimals: 9 });
  });
});
