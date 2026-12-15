import type { StrategyIR } from "@/lib/strategy-ir/schema";
import { sameOnChainAsset } from "@/lib/strategy-ir/assets";
import { denied, isLpVenue, protocols, type Intent } from "./intent";

/** A translator can choose structure, but only explicit prompt terms can override market/model rates. */
export function groundPlannerRates(t: Intent, ir: StrategyIR): StrategyIR {
  return { ...ir, legs: ir.legs.map(leg => {
    switch (leg.kind) {
      case "clmm-lp": return { ...leg, poolAprPct: t.lpApr };
      case "supply": return { ...leg, aprPct: t.supplyApr };
      case "stake": return { ...leg, apyPct: t.stakeApy };
      case "borrow": return { ...leg, borrowAprPct: t.borrowApr, liquidationThresholdPct: t.threshold };
      default: return leg;
    }
  }) };
}

/** This checks identifiable constraints, never certifies full natural-language equivalence. */
export function mismatch(t: Intent, ir: StrategyIR): string | undefined {
  if (ir.mode === "out-of-scope") return;
  if (ir.mode === "wallet-audit") {
    if (!/\b(?:vi|wallet|rebalance|tai can bang|audit)\b/.test(t.text) || t.capital || t.buy || t.borrow) return "wallet";
    if (!ir.targetWallet && /(?:\.sol\b|\b[a-z0-9]{32,44}\b|\bdemo\b|gia lap)/.test(t.text)) return "wallet";
    if (ir.targetWallet === "demo" && !/\b(?:demo|gia lap|paper)\b/.test(t.text)) return "wallet";
    if (ir.targetWallet && !t.text.includes(ir.targetWallet.toLowerCase()) && ir.targetWallet !== "demo") return "wallet";
    return;
  }
  if (ir.mode === "compare" || ir.mode === "whale") {
    const syms = ir.mode === "compare" ? ir.compareSymbols : [ir.whaleSymbol];
    if (ir.mode === "compare" ? !/\b(?:compare|so sanh|vs)\b/.test(t.text) : !/\b(?:whale|ca voi)\b/.test(t.text)) return "mode";
    if (t.capital || !syms?.length || syms.some(s => !s || !t.text.includes(s.toLowerCase()))) return "asset";
    return;
  }
  if (t.invalid || (t.capital && (t.capital.amount !== ir.capital.amount ||
    !sameOnChainAsset(t.capital.symbol, ir.capital.symbol) ||
    (t.capital.denomination === "token" && ir.capital.denomination !== "token")))) return "capital";
  if (t.blockedBuy) return "buy";
  if (t.restrictedTo) {
    const [leg] = ir.legs;
    if (ir.legs.length !== 1 || (leg.kind !== "spot" && leg.kind !== "supply") || leg.kind !== t.restrictedTo ||
        leg.funding.source !== "wallet" || leg.funding.weightPct !== 100) return "asset";
    if (leg.kind === "supply" && (ir.mode !== "strategy" || !sameOnChainAsset(leg.asset, ir.capital.symbol))) return "supply";
    if (leg.kind === "spot" && ir.mode !== "token-audit") return "mode";
  }
  if (t.crashShockPct !== undefined && t.crashShockPct !== ir.crashShockPct) return "scenario";
  const loans = ir.legs.filter(l => l.kind === "borrow");
  if ((!t.borrow && (loans.length || ir.leverageAllowed)) || (t.borrow && !loans.length)) return "borrow";
  const lps = ir.legs.filter(l => l.kind === "clmm-lp");
  const stakes = ir.legs.filter(l => l.kind === "stake");
  if (t.lpApr !== undefined && (lps.length !== 1 || lps[0].poolAprPct !== t.lpApr)) return "lp_apr";
  if (t.threshold !== undefined && (loans.length !== 1 || loans[0].liquidationThresholdPct !== t.threshold)) return "liquidation_threshold";
  if (t.supplyApr !== undefined) {
    const deposits = ir.legs.filter(l => l.kind === "supply");
    if (deposits.length !== 1 || deposits[0].aprPct !== t.supplyApr) return "supply_apr";
  }
  if (t.stakeApy !== undefined && (stakes.length !== 1 || stakes[0].apyPct !== t.stakeApy)) return "stake_apy";
  if (t.borrowApr !== undefined && (loans.length !== 1 || loans[0].borrowAprPct !== t.borrowApr)) return "borrow_apr";
  if (t.stakePct !== undefined && (stakes.length !== 1 || stakes[0].funding.source !== "wallet" ||
      stakes[0].funding.weightPct !== t.stakePct)) return "stake_weight";
  if (t.loss !== undefined && (t.noLp || t.noBorrow && loans.length || ir.legs.length)) return "scenario";
  const spot = ir.legs.filter(l => l.kind === "spot" || l.kind === "dca");
  if (stakes.some(l => !sameOnChainAsset(l.outputAsset, { jito: "jitoSOL", marinade: "mSOL", blazestake: "bSOL" }[l.protocol]))) return "asset";
  if (stakes.length && (!t.stake || denied(t.text, "stake|staking"))) return "stake";
  if (lps.length && !t.replay && !/\b(?:lp|clmm|liquidity|thanh khoan|orca|raydium|meteora)\b/.test(t.text)) return "protocol";
  if (t.weights && (t.weights.length !== ir.legs.length || !t.weights.every(({ asset, pct }) => spot.some(l =>
      sameOnChainAsset(asset, l.asset) && l.funding.source === "wallet" && l.funding.weightPct === pct)))) return "split";
  if (t.stop !== undefined && !spot.some(l => l.stopLossPct === t.stop) ||
      t.take !== undefined && !spot.some(l => l.takeProfitPct === t.take)) return "limits";
  if (spot.some(l => (l.takeProfitPct !== undefined && l.takeProfitPct !== t.take) ||
      (l.stopLossPct !== undefined && l.stopLossPct !== t.stop))) return "limits";
  if (t.stake && !t.buy && !t.equal && !t.borrow && !t.reserve && !t.weights &&
      !/\b(?:lp|clmm|supply|split|chia|spot|dca)\b/.test(t.text) && ir.legs.some(l => l.kind !== "stake")) return "stake";
  if (t.buy && !t.split && !t.weights && !t.reserve && !t.stake && !t.borrow &&
      !/\b(?:dca|lp|clmm|supply|trigger)\b/.test(t.text) && ir.mode !== "token-audit") return "mode";
  const used = new Set<string>(ir.legs.flatMap(l => "protocol" in l ? [l.protocol] : "dex" in l ? [l.dex] : []));
  if (loans.some(l => (l.loopIterations ?? 1) > 1) && !/\b(?:loop|lap|vong)\b/.test(t.text)) return "loop";
  if (t.noLp && lps.length || t.banned.some(p => used.has(p))) return "protocol";
  if (t.stake && !stakes.length || t.onlyStake && ir.legs.some(l => l.kind !== "stake")) return "stake";
  const lossBudgetSingleLpVenue =
    t.loss !== undefined && ir.maxLossUsd === t.loss && ir.legs.length === 0 && t.lpVenues.length === 1
      ? t.lpVenues[0]
      : undefined;
  for (const protocol of protocols) {
    if (new RegExp("\\b" + protocol + "\\b").test(t.text) && !t.banned.includes(protocol) &&
      !used.has(protocol) && !(t.buy && t.target?.toLowerCase() === protocol) &&
      !(t.replay && lps[0]?.dex === "model") &&
      !(lossBudgetSingleLpVenue && isLpVenue(protocol) && lossBudgetSingleLpVenue === protocol)) return "protocol";
  }
  if (t.loss !== undefined && ir.maxLossUsd === t.loss && ir.legs.length === 0 && t.lpPair &&
      (!sameOnChainAsset(t.lpPair.baseAsset, "SOL") || !sameOnChainAsset(t.lpPair.quoteAsset, "USDC"))) return "asset";
  if (t.ltv !== undefined && (!loans.length || loans.some(l => l.ltvPct !== t.ltv))) return "ltv";
  if (t.band !== undefined && (!lps.length || lps.some(l => l.lowerPct !== t.band || l.upperPct !== t.band))) return "range";
  if (t.days !== undefined && t.days !== ir.horizonDays) return "horizon";
  if (t.loss !== ir.maxLossUsd || t.replay !== ir.wantsBacktest90d) return "scenario";
  if (t.reserve !== undefined && !ir.legs.some(l => l.kind === "reserve" && l.funding.source === "wallet" &&
    l.funding.weightPct === t.reserve && l.asset === (t.reserveAsset ?? (/\busdt\b/.test(t.text) ? "USDT" : "USDC")))) return "reserve";
  if (t.equal && (!t.split || ir.legs.length !== 2 || !t.split.every(asset => ir.legs.some(l =>
    l.kind === "spot" && sameOnChainAsset(l.asset, asset) && l.funding.source === "wallet" && l.funding.weightPct === 50)))) return "split";
  if (ir.mode === "token-audit" && (ir.legs.length !== 1 || ir.legs[0]?.kind !== "spot")) return "asset";
  if ((t.buy || ir.mode === "token-audit") && t.target && !t.split &&
    !ir.legs.some(l => (l.kind === "spot" || l.kind === "dca") && sameOnChainAsset(l.asset, t.target!))) return "asset";
  if (t.replay && ir.legs.length !== 1) return "replay";
  return;
}
