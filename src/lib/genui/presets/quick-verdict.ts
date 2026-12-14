import { plannerBuyQuote } from "@/lib/ticket-quote";
import { fresh } from "@/lib/market-risk/policy";
import { evaluatePreTradeVerdict, type PreTradeVerdictSummary } from "@/lib/pretrade-risk";
import type { SolanaPool } from "@/lib/types";
import type { GatheredEvidence } from "../types";

function parseCoinGeckoAuthorityFlag(val: string | null | undefined): boolean | null {
  if (!val) return null;
  const lower = val.trim().toLowerCase();
  if (!lower || ["no", "false", "none", "revoked", "disabled", "null"].includes(lower)) {
    return false;
  }
  return true;
}

export function buildVerdictChecklistFromEvidence(
  evidence?: GatheredEvidence,
  pool?: SolanaPool | null,
  tradeAmountUsd?: number,
  stopLossPct = 20,
): PreTradeVerdictSummary {
  const initialPool = pool ?? evidence?.primaryPool ?? null;
  const targetMint = (initialPool?.baseMint ?? evidence?.risk?.mint ?? "").trim();
  const candidate = evidence?.risksByMint?.[targetMint] ?? evidence?.risk;
  const risk = targetMint && candidate?.mint === targetMint && candidate.onChain?.mint === targetMint &&
      candidate.onChain.extensions && candidate.coingecko &&
      (!initialPool || !candidate.coingecko.poolAddress || candidate.coingecko.poolAddress === initialPool.address) &&
      (!candidate.coingecko.mint || candidate.coingecko.mint === targetMint) &&
      (!initialPool || candidate.poolAddress === initialPool.address) &&
      fresh(Date.parse(candidate.onChain.fetchedAt), Date.now()) ? candidate : null;
  const resolvedPool = initialPool ?? evidence?.poolsByMint?.[targetMint] ?? null;
  const jup = targetMint && tradeAmountUsd != null
    ? plannerBuyQuote(evidence?.jupiterByMint?.[targetMint], targetMint, tradeAmountUsd)
      ?? plannerBuyQuote(evidence?.jupiter, targetMint, tradeAmountUsd)
    : null;

  const mintAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.mintAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.mintAuthority)
    : null;
  const freezeAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.freezeAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.freezeAuthority)
    : null;

  const jupiterImpactPct = jup?.jupiterPriceImpactPct ?? null;

  const poolTxns24h =
    resolvedPool?.buys24h != null && resolvedPool.sells24h != null
      ? resolvedPool.buys24h + resolvedPool.sells24h
      : null;

  const transferFeeBps =
    risk?.onChain.transferFeeBps ??
    risk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const hasTransferHook = Boolean(risk?.onChain.extensions.transferHook?.programId);

  return evaluatePreTradeVerdict({
    baseMint: resolvedPool?.baseMint ?? risk?.mint ?? null,
    baseSymbol: resolvedPool?.baseSymbol ?? risk?.symbol ?? null,
    mintAuthorityActive,
    freezeAuthorityActive,
    isToken2022: risk?.onChain.tokenProgram === "token-2022",
    hasPermanentDelegate: Boolean(
      risk?.onChain.extensions.permanentDelegate ?? risk?.onChain.permanentDelegate,
    ),
    transferFeeBps,
    hasTransferHook,
    hasTransferHookAuthority: Boolean(
      !hasTransferHook && risk?.onChain.extensions.transferHook?.authority,
    ),
    isPaused: Boolean(risk?.onChain.extensions.pausableConfig?.paused),
    defaultAccountStateFrozen:
      risk?.onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
    hasMintCloseAuthority: Boolean(
      risk?.onChain.extensions.mintCloseAuthority ?? risk?.onChain.mintCloseAuthority,
    ),
    hasConfigurableTransferFeeAuthority: Boolean(
      transferFeeBps === 0 && risk?.onChain.extensions.transferFeeConfig?.configAuthority,
    ),
    top10Pct: risk?.effectiveTop10Pct ?? null,
    tvlUsd: resolvedPool?.reserveUsd ?? null,
    volume24hUsd: resolvedPool?.volume24hUsd ?? null,
    txns24h: poolTxns24h,
    jupiterImpactPct,
    isHoneypot: risk?.coingecko.isHoneypot ?? null,
    // A failed buy quote says nothing about the reverse route.
    tradeAmountUsd: tradeAmountUsd ?? jup?.amountUsd ?? 2_000,
    stopLossPct,
  });
}

export function formatConciseVerdictTitle(
  verdict: PreTradeVerdictSummary,
  isVi: boolean,
): string {
  if (verdict.level === "danger") {
    return isVi
      ? `Rủi ro cao · ${verdict.failedCount} cảnh báo`
      : `High risk · ${verdict.failedCount} ${verdict.failedCount === 1 ? "issue" : "issues"}`;
  }
  if (verdict.level === "caution") {
    return isVi
      ? `Lưu ý · ${verdict.warnCount} cảnh báo`
      : `Note · ${verdict.warnCount} ${verdict.warnCount === 1 ? "warning" : "warnings"}`;
  }
  return isVi
    ? `An toàn · ${verdict.passedCount}/${verdict.totalCount} đạt`
    : `Safe · ${verdict.passedCount}/${verdict.totalCount} passed`;
}
