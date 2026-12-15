import Decimal from "decimal.js";
import type { ExecutionStepSpec } from "@/lib/execution-flow";
import type { PaperWalletState } from "@/lib/paper-wallet";
import { JITOSOL_MINT } from "@/lib/protocol-simulate";
import { KNOWN_MINT_DECIMALS } from "@/lib/solana-assets";
import type { StrategyRunRecord } from "@/lib/strategy-runs";

interface Sizing {
  amountUsd: number;
  tokenAmountUi?: number;
  collateralAmountUsd?: number;
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
}

type Entry = { step: ExecutionStepSpec; live: Sizing };
export type DemoPlan = { id: string; identity: string; sizing: Sizing }[];

function identity(s: ExecutionStepSpec) {
  return JSON.stringify([s.protocol, s.actionKind, s.inputMint, s.outputMint, s.secondaryInputMint,
    s.poolAddress, s.fundingSource, s.dependsOnStepId, s.dependsOnStepIds, s.repayTargetStepId, s.slippageBps]);
}

export function matchesDemoPlan(entries: readonly Entry[], plan: DemoPlan) {
  return Array.isArray(plan) && entries.length === plan.length && entries.every(({ step }, i) => {
    const item = plan[i];
    return item?.id === step.id && identity(step) === item.identity &&
      Number.isFinite(item.sizing?.amountUsd) && item.sizing.amountUsd >= 0 &&
      Object.values(item.sizing).every(v => v === undefined || Number.isFinite(v));
  });
}

export function pinDemoPlan(entries: readonly Entry[], scale = 1, wallet?: Pick<PaperWalletState, "positions"> | null): DemoPlan {
  const scaled = (value: number, decimals: number) => {
    const result = new Decimal(value).times(scale);
    const rounded = result.toDecimalPlaces(decimals, Decimal.ROUND_DOWN);
    // A nonzero allocation below one atom is invalid, never a skipped zero step.
    return result.gt(0) && rounded.isZero() ? result.toNumber() : rounded.toNumber();
  };
  return entries.map(({ step, live }) => {
    const token = live.tokenAmountUi ?? step.tokenAmountUi;
    const decimals = wallet?.positions[step.inputMint]?.decimals ?? KNOWN_MINT_DECIMALS[step.inputMint] ?? 6;
    const collateral = live.collateralAmountUsd ?? step.collateralAmountUsd;
    return {
      id: step.id, identity: identity(step),
      sizing: {
        amountUsd: scaled(live.amountUsd, 6),
        ...(token !== undefined ? { tokenAmountUi: scaled(token, decimals) } : {}),
        ...(collateral !== undefined ? { collateralAmountUsd: scaled(collateral, 6) } : {}),
        rangePct: live.rangePct ?? step.rangePct,
        lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
        upperRangePct: live.upperRangePct ?? step.upperRangePct,
      },
    };
  });
}

/** Only a booked stake output can replace a SOL-denominated collateral estimate. */
export function demoTokenQuantity(step: ExecutionStepSpec, live: Sizing, run: StrategyRunRecord | null) {
  const estimate = live.tokenAmountUi ?? step.tokenAmountUi;
  if (step.protocol !== "kamino" || step.inputMint !== JITOSOL_MINT ||
      (step.actionKind !== "kamino-borrow" && step.actionKind !== "kamino-collateral")) return estimate;
  const parent = run?.steps.find(s => s.stepId === step.dependsOnStepId && s.state === "executed" && s.protocol === "jito");
  const received = parent?.demoReceipt?.changes.find(c =>
    c.account === "wallet" && c.mint === JITOSOL_MINT && c.quantity > 0);
  if (!parent || !received) return step.dependsOnStepId ? undefined : estimate;
  const collateral = live.collateralAmountUsd ?? step.collateralAmountUsd;
  if (!collateral || collateral >= parent.amountUsd) return received.quantity;
  return new Decimal(received.quantity).times(collateral).div(parent.amountUsd)
    .toDecimalPlaces(9, Decimal.ROUND_DOWN).toNumber();
}
