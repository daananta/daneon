import { walletAuditPrompt } from "@/lib/genui/assistant-starters";
import type { RefreshPlanTarget } from "@/lib/genui/types";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import { isValidSolDomain } from "@/lib/solana-wallet-client";
import { explicitReplayPair, replayCapitalSide, singleLpReplay } from "@/lib/strategy-ir/lp-replay";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

// Older workspaces have no original prompt. Only replay unambiguous, self-contained requests.
export function buildFallbackRefreshPrompt(
  spec: GenUiAppSpec,
  values: Record<string, number>,
  isVi: boolean,
): string | null {
  const audit = spec.widgets.find((w) => w.type === "holdings-audit");
  if (audit) {
    const label = audit.walletLabel?.trim();
    return label && (label === "Demo" || isValidSolDomain(label))
      ? walletAuditPrompt(label, isVi ? "vi" : "en")
      : null;
  }

  const { ir } = validateStrategyIR(spec.strategySource?.ir);
  if (!ir) return null;
  const input = (key: string) => values[key] ?? spec.inputs.find((i) => i.key === key)?.defaultValue;
  const inTokens = ir.capital.denomination === "token";
  const principal = input(inTokens ? "capitalQty" : "capitalUsd") ?? ir.capital.amount;
  const days = input("horizonDays") ?? ir.horizonDays;
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isInteger(days) || days < 1) return null;
  // The Vietnamese intent parser treats exactly three fractional digits as a thousands group.
  const raw = String(principal);
  if (raw.includes("e")) return null;
  const amount = isVi && /\.\d{3}$/.test(raw) ? raw + "0" : raw;

  const [leg] = ir.legs;
  if (
    ir.mode === "token-audit" &&
    ir.legs.length === 1 &&
    leg.kind === "spot" &&
    ir.capital.symbol === "USDC" &&
    /^[a-z][a-z0-9_]{1,19}$/i.test(leg.asset)
  ) {
    const sl = input("stopLossPct") ?? leg.stopLossPct;
    const tp = input("takeProfitPct") ?? leg.takeProfitPct;
    const request = isVi
      ? `Mô phỏng mua ${leg.asset} với ${amount} USDC trong ${days} ngày`
      : `Simulate buying ${leg.asset} with ${amount} USDC for ${days} days`;
    return request + (sl ? `, SL ${Math.abs(sl)}%` : "") + (tp ? `, TP ${tp}%` : "");
  }

  if (!inTokens && !["USDC", "USD", "USDT"].includes(ir.capital.symbol)) return null;
  const capital = inTokens || ir.capital.symbol === "USDT" ? `${amount} ${ir.capital.symbol}` : `$${amount}`;
  if (ir.mode === "strategy" && ir.maxLossUsd && !ir.legs.length && !inTokens) {
    const loss = input("maxLossBudgetUsd") ?? ir.maxLossUsd;
    const cards = spec.widgets.find((w) => w.type === "strategy-cards");
    const crash = Math.abs(cards?.crashShockPct ?? ir.crashShockPct ?? ir.shockRange.minPct);
    if (!Number.isInteger(loss) || loss <= 0 || !Number.isInteger(crash) || crash < 5 || crash > 95) return null;
    return isVi
      ? `Mô phỏng dòng tiền ${days} ngày với ${capital}, lỗ tối đa $${loss} khi thị trường sập ${crash}%`
      : `Model ${days} days of cashflow with ${capital}, max loss $${loss} on a ${crash}% crash`;
  }

  const lp = singleLpReplay(ir);
  if (!lp || lp.swapRatioToBasePct !== undefined || Math.abs(lp.lowerPct) !== lp.upperPct) return null;
  const range = input("rangePct") ?? lp.upperPct;
  if (!Number.isInteger(range) || range < 2 || range > 85) return null;
  const pair = `${lp.baseAsset}/${lp.quoteAsset}`;
  const parsed = explicitReplayPair(pair);
  if (
    parsed?.baseAsset !== lp.baseAsset.toUpperCase() ||
    parsed.quoteAsset !== lp.quoteAsset.toUpperCase() ||
    (inTokens && !replayCapitalSide(ir))
  ) {
    return null;
  }
  return isVi
    ? `Backtest ${days} ngày LP ${pair} ±${range}% vốn ${capital}`
    : `Backtest ${pair} CLMM LP ±${range}% for ${days} days with ${capital}`;
}

export function buildRefreshTarget(
  node: WhiteboardNodeItem | undefined,
  spec: GenUiAppSpec,
  values: Record<string, number>,
): RefreshPlanTarget | null {
  const isHoldingsAudit = spec.widgets.some((w) => w.type === "holdings-audit");
  if (isHoldingsAudit) {
    return {
      ...(node?.id ? { nodeId: node.id } : {}),
      ...(spec.specId ? { specId: spec.specId } : {}),
      mode: "wallet-audit",
    };
  }
  const primaryPool = spec.strategySource?.market?.primaryPool as Partial<SolanaPool> | undefined;
  const mint = spec.evaluatedSpotMint ?? primaryPool?.baseMint;
  const poolAddress =
    spec.swapTargetPoolAddress ??
    primaryPool?.address ??
    (node?.poolAddress?.trim() || undefined);
  const venue = primaryPool?.dexId;
  const symbol = spec.evaluatedSpotSymbol ?? primaryPool?.baseSymbol;
  const validated = validateStrategyIR(spec.strategySource?.ir);
  let nextIr = validated.ir;
  if (nextIr) {
    const inputVal = (key: string) =>
      values[key] ?? spec.inputs.find((i) => i.key === key)?.defaultValue;
    const inTokens = nextIr.capital.denomination === "token";
    const principal = inputVal(inTokens ? "capitalQty" : "capitalUsd");
    const days = inputVal("horizonDays");
    const updatedCapital =
      typeof principal === "number" && Number.isFinite(principal) && principal > 0
        ? { ...nextIr.capital, amount: principal }
        : nextIr.capital;
    const updatedDays =
      typeof days === "number" && Number.isInteger(days) && days >= 1
        ? days
        : nextIr.horizonDays;
    let updatedLegs = nextIr.legs;
    if (nextIr.mode === "token-audit" && nextIr.legs.length === 1 && nextIr.legs[0].kind === "spot") {
      const sl = inputVal("stopLossPct");
      const tp = inputVal("takeProfitPct");
      updatedLegs = [
        {
          ...nextIr.legs[0],
          ...(typeof sl === "number" && Number.isFinite(sl) && sl > 0 ? { stopLossPct: Math.abs(sl) } : {}),
          ...(typeof tp === "number" && Number.isFinite(tp) && tp > 0 ? { takeProfitPct: tp } : {}),
        },
      ];
    } else if (nextIr.legs.length === 1 && nextIr.legs[0].kind === "clmm-lp") {
      const range = inputVal("rangePct");
      if (
        typeof range === "number" &&
        Number.isInteger(range) &&
        range >= 2 &&
        range <= 85 &&
        Math.abs(nextIr.legs[0].lowerPct) === nextIr.legs[0].upperPct
      ) {
        updatedLegs = [{ ...nextIr.legs[0], lowerPct: -range, upperPct: range }];
      }
    }
    const maxLoss = nextIr.maxLossUsd !== undefined ? inputVal("maxLossBudgetUsd") : undefined;
    const candidate = {
      ...nextIr,
      capital: updatedCapital,
      horizonDays: updatedDays,
      legs: updatedLegs,
      ...(typeof maxLoss === "number" && Number.isInteger(maxLoss) && maxLoss > 0
        ? { maxLossUsd: maxLoss }
        : {}),
    };
    nextIr = validateStrategyIR(candidate).ir ?? nextIr;
  }
  if (!mint && !poolAddress && !nextIr) return null;
  const mode =
    nextIr?.mode === "token-audit" || nextIr?.mode === "strategy" || nextIr?.mode === "wallet-audit"
      ? nextIr.mode
      : undefined;
  return {
    ...(node?.id ? { nodeId: node.id } : {}),
    ...(spec.specId ? { specId: spec.specId } : {}),
    ...(mint ? { mint } : {}),
    ...(symbol ? { symbol } : {}),
    ...(poolAddress ? { poolAddress } : {}),
    ...(venue ? { venue } : {}),
    ...(mode ? { mode } : {}),
    ...(nextIr ? { ir: nextIr } : {}),
  };
}
