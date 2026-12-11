import { describe, expect, it } from "vitest";
import {
  computeExpectedStepBalanceDelta,
  type LiveStepMetrics,
} from "@/lib/execution-step-delta";
import type { ExecutionStepSpec } from "@/lib/execution-flow";
import type { ProtocolSimulateResponse } from "@/lib/protocol-simulate";

function makeStep(overrides: Partial<ExecutionStepSpec>): ExecutionStepSpec {
  return {
    id: "step_1",
    stepNumber: 1,
    protocol: "jupiter",
    actionKind: "buy",
    titleVi: "Đổi USDC sang SOL",
    titleEn: "Swap USDC to SOL",
    subtitleVi: "",
    subtitleEn: "",
    inputSymbol: "USDC",
    outputSymbol: "SOL",
    inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    outputMint: "So11111111111111111111111111111111111111112",
    amountUsd: 10_000,
    deepLinkUrl: "https://jup.ag/",
    deepLinkLabel: "Jupiter",
    fundingSource: "wallet",
    ...overrides,
  };
}

function makeLive(overrides: Partial<LiveStepMetrics> = {}): LiveStepMetrics {
  return {
    amountUsd: 10_000,
    syncedFromGenUi: true,
    active: true,
    ...overrides,
  };
}

const BASE_FLAGS = {
  isAuditStep: false,
  isReserveStep: false,
  isKaminoSupplyStep: false,
  isKaminoBorrowStep: false,
  isKaminoRepayStep: false,
  isLpStep: false,
  isLpWithdrawStep: false,
  isUnstakeStep: false,
  isExternalManualStep: false,
};

describe("computeExpectedStepBalanceDelta", () => {
  it("formats Swap USDC -> SOL with exact -X USDC and +Y SOL from live prices, and upgrades to simulated quote", () => {
    const step = makeStep({});
    const est = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      step,
      live: makeLive({ amountUsd: 10_000 }),
      inputPriceUsd: 1,
      outputPriceUsd: 57,
      isVi: false,
    });
    expect(est.isSimulated).toBe(false);
    expect(est.prefix).toBe("Est. after TX:");
    expect(est.chips).toEqual([
      { text: "-10,000 USDC", tone: "out" },
      { text: "+175.44 SOL", tone: "in" },
    ]);

    const simRes = {
      outAmountUi: 175.1234,
      inAmountUi: 10_000,
    } as ProtocolSimulateResponse;
    const sim = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      step,
      live: makeLive({ amountUsd: 10_000 }),
      simResponse: simRes,
      inputPriceUsd: 1,
      outputPriceUsd: 57,
      isVi: true,
    });
    expect(sim.isSimulated).toBe(true);
    expect(sim.prefix).toBe("Sau GD (mô phỏng):");
    expect(sim.chips).toEqual([
      { text: "-10,000 USDC", tone: "out" },
      { text: "+175.12 SOL", tone: "in" },
    ]);
  });

  it("handles Stake SOL -> jitoSOL cleanly both with known jitoSOL price and unknown price fallback", () => {
    const step = makeStep({
      protocol: "jito",
      actionKind: "stake",
      inputSymbol: "SOL",
      outputSymbol: "jitoSOL",
      tokenAmountUi: 100,
      tokenAmountUnit: "SOL",
    });
    const known = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      step,
      live: makeLive({ amountUsd: 5_700, tokenAmountUi: 100, tokenAmountUnit: "SOL" }),
      inputPriceUsd: 57,
      outputPriceUsd: 75,
      isVi: false,
    });
    expect(known.chips).toEqual([
      { text: "-100 SOL", tone: "out" },
      { text: "+76 jitoSOL", tone: "in" },
    ]);

    const unknownOut = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      step,
      live: makeLive({ amountUsd: 5_700, tokenAmountUi: 100, tokenAmountUnit: "SOL" }),
      inputPriceUsd: 57,
      outputPriceUsd: 0,
      isVi: false,
    });
    expect(unknownOut.chips).toEqual([
      { text: "-100 SOL", tone: "out" },
      { text: "+~$5,700 jitoSOL", tone: "in" },
    ]);
  });

  it("covers Kamino Supply, Withdraw, Collateralize+Borrow, and Repay in EN and VI", () => {
    const supply = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isKaminoSupplyStep: true,
      step: makeStep({ protocol: "kamino", actionKind: "kamino-supply", inputSymbol: "USDC", outputSymbol: "USDC", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 1,
      outputPriceUsd: 1,
      protocolLabel: "Kamino",
      isVi: true,
    });
    expect(supply.chips).toEqual([
      { text: "-4,000 USDC (ví)", tone: "out" },
      { text: "+4,000 USDC (Gửi Kamino)", tone: "in" },
    ]);

    const withdraw = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isLpWithdrawStep: true,
      step: makeStep({ protocol: "kamino", actionKind: "lp-withdraw", inputSymbol: "USDC", outputSymbol: "USDC", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 1,
      outputPriceUsd: 1,
      protocolLabel: "Kamino",
      isVi: false,
    });
    expect(withdraw.chips).toEqual([
      { text: "-4,000 USDC (Kamino Supply)", tone: "neutral" },
      { text: "+4,000 USDC (wallet)", tone: "in" },
    ]);

    const borrow = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isKaminoBorrowStep: true,
      step: makeStep({
        protocol: "kamino",
        actionKind: "kamino-borrow",
        inputSymbol: "jitoSOL",
        outputSymbol: "USDC",
        collateralSymbol: "jitoSOL",
        collateralAmountUsd: 10_000,
        amountUsd: 4_000,
      }),
      live: makeLive({ amountUsd: 4_000, collateralAmountUsd: 10_000, collateralSymbol: "jitoSOL" }),
      inputPriceUsd: 75,
      outputPriceUsd: 1,
      collateralPriceUsd: 75,
      isVi: false,
    });
    expect(borrow.chips).toEqual([
      { text: "-133.33 jitoSOL (collateral)", tone: "out" },
      { text: "+4,000 USDC (wallet)", tone: "in" },
      { text: "Debt +4,000 USDC", tone: "debt" },
    ]);

    const repay = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isKaminoRepayStep: true,
      step: makeStep({ protocol: "kamino", actionKind: "kamino-repay", inputSymbol: "USDC", outputSymbol: "USDC", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 1,
      outputPriceUsd: 1,
      isVi: true,
    });
    expect(repay.chips).toEqual([
      { text: "-4,000 USDC (ví)", tone: "out" },
      { text: "-4,000 USDC nợ (Hạ LTV)", tone: "in" },
    ]);
  });

  it("covers CLMM LP deposit, CLMM remove LP, Read-only Audit, Reserve Hold, and $0 skip", () => {
    const lpDep = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isLpStep: true,
      step: makeStep({ protocol: "orca", actionKind: "lp-deposit", inputSymbol: "SOL", outputSymbol: "SOL/USDC", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 57,
      outputPriceUsd: 1,
      lpBasePriceUsd: 57,
      lpPrimarySym: "SOL",
      lpSecondarySym: "USDC",
      lpBaseUsedUsd: 2_000,
      lpQuoteUsedUsd: 2_000,
      rangeTag: "±15%",
      isVi: false,
    });
    expect(lpDep.chips).toEqual([
      { text: "-35.088 SOL", tone: "out" },
      { text: "-2,000 USDC", tone: "out" },
      { text: "+LP SOL/USDC (±15%)", tone: "in" },
    ]);

    const lpRem = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isLpWithdrawStep: true,
      step: makeStep({ protocol: "orca", actionKind: "lp-withdraw", inputSymbol: "SOL", outputSymbol: "SOL", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 57,
      outputPriceUsd: 1,
      lpBasePriceUsd: 57,
      lpPrimarySym: "SOL",
      lpSecondarySym: "USDC",
      isVi: false,
    });
    expect(lpRem.chips).toEqual([
      { text: "-LP SOL/USDC", tone: "neutral" },
      { text: "+35.088 SOL", tone: "in" },
      { text: "+2,000 USDC", tone: "in" },
    ]);

    const audit = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isAuditStep: true,
      step: makeStep({ protocol: "solana-audit", actionKind: "audit" }),
      live: makeLive({ amountUsd: 0 }),
      inputPriceUsd: 0,
      outputPriceUsd: 0,
      isVi: true,
    });
    expect(audit.chips).toEqual([{ text: "Không đổi số dư ví (chỉ đọc on-chain)", tone: "neutral" }]);

    const hold = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      isReserveStep: true,
      step: makeStep({ protocol: "reserve", actionKind: "hold", inputSymbol: "USDC", outputSymbol: "USDC", amountUsd: 4_000 }),
      live: makeLive({ amountUsd: 4_000 }),
      inputPriceUsd: 1,
      outputPriceUsd: 1,
      isVi: false,
    });
    expect(hold.chips).toEqual([{ text: "Keep 4,000 USDC in wallet", tone: "neutral" }]);

    const skipped = computeExpectedStepBalanceDelta({
      ...BASE_FLAGS,
      step: makeStep({ amountUsd: 0 }),
      live: makeLive({ amountUsd: 0 }),
      inputPriceUsd: 1,
      outputPriceUsd: 57,
      isVi: false,
    });
    expect(skipped.chips).toEqual([{ text: "Skipped ($0 allocation)", tone: "neutral" }]);
  });
});
