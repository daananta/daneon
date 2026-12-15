import Decimal from "decimal.js";
import type { ExecutionStepSpec } from "@/lib/execution-flow";
import type { PaperWalletState } from "@/lib/paper-wallet";
import { KNOWN_MINT_DECIMALS, USDC_MINT } from "@/lib/solana-assets";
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

/** Resolve exact spendable token quantity from a booked parent receipt for prior-step non-USDC legs
 * (Jito stake/unstake, Jupiter token-to-token swap/sell, Kamino collateral/supply), falling back to
 * the wallet-denominated estimate only for standalone wallet-funded steps. */
export function demoTokenQuantity(
  step: ExecutionStepSpec,
  live: Sizing,
  run: StrategyRunRecord | null,
  wallet?: Pick<PaperWalletState, "positions"> | null,
) {
  const estimate = live.tokenAmountUi ?? step.tokenAmountUi;
  if (!step.inputMint || step.inputMint === USDC_MINT ||
      step.protocol === "solana-audit" || step.protocol === "reserve" ||
      step.actionKind === "lp-deposit" || step.actionKind === "lp-withdraw") {
    return estimate;
  }
  const parents = [...new Set([step.dependsOnStepId, ...(step.dependsOnStepIds ?? [])].filter((id): id is string => Boolean(id)))];
  if (!parents.length) return estimate;

  const isBorrow = step.protocol === "kamino" && (step.actionKind === "kamino-borrow" || step.actionKind === "kamino-collateral");
  const expectsPriorReceipt =
    step.fundingSource === "prior-step" ||
    (step.fundingSource !== "wallet" && (step.protocol === "jito" || step.protocol === "jupiter" || step.protocol === "kamino"));
  if (!expectsPriorReceipt) return estimate;

  const matchingParents = run?.steps.filter(s =>
    parents.includes(s.stepId) &&
    s.state === "executed" &&
    s.demoReceipt?.changes.some(c => c.account === "wallet" && c.mint === step.inputMint && c.quantity > 0)
  ) ?? [];

  if (matchingParents.length !== 1) return undefined;

  const parent = matchingParents[0];
  const credit = parent.demoReceipt!.changes.find(
    c => c.account === "wallet" && c.mint === step.inputMint && c.quantity > 0
  )!;
  let remaining = new Decimal(credit.quantity);
  for (const rec of run!.steps) {
    if (rec.state !== "executed") continue;
    for (const spent of rec.demoReceipt?.consumed ?? []) {
      if (spent.stepId === parent.stepId && spent.mint === step.inputMint) {
        remaining = remaining.minus(spent.quantity);
      }
    }
  }
  if (remaining.lte(0)) return undefined;

  const targetUsd = isBorrow ? (live.collateralAmountUsd ?? step.collateralAmountUsd) : live.amountUsd;
  const plannedParentUsd = run!.demoPlan?.find(p => p.id === parent.stepId)?.sizing.amountUsd;
  const parentBaseUsd = plannedParentUsd && plannedParentUsd > 0 ? plannedParentUsd : parent.amountUsd;
  if (!targetUsd || !parentBaseUsd || targetUsd >= parentBaseUsd) {
    return remaining.toNumber();
  }
  const decimals = wallet?.positions[step.inputMint]?.decimals ?? KNOWN_MINT_DECIMALS[step.inputMint] ?? 6;
  const share = new Decimal(credit.quantity).times(targetUsd).div(parentBaseUsd)
    .toDecimalPlaces(decimals, Decimal.ROUND_DOWN);
  const capped = Decimal.min(remaining, share);
  return capped.gt(0) ? capped.toNumber() : undefined;
}
