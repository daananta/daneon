import {
  evaluatePreTradeVerdict,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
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
  const poolMint = pool?.baseMint?.trim() || null;
  const primaryMint = evidence?.primaryPool?.baseMint?.trim() || null;
  const poolHasDedicatedEvidence = Boolean(
    poolMint &&
      (evidence?.risksByMint?.[poolMint] || evidence?.jupiterByMint?.[poolMint]),
  );
  const initialPool =
    pool && (!primaryMint || (poolMint !== primaryMint && poolHasDedicatedEvidence))
      ? pool
      : (evidence?.primaryPool ?? pool ?? null);
  const targetMint =
    (initialPool?.baseMint ?? evidence?.risk?.mint ?? "").trim() || null;

  const risk =
    (targetMint ? evidence?.risksByMint?.[targetMint] : undefined) ??
    (evidence?.risk && (!targetMint || evidence.risk.mint.trim() === targetMint)
      ? evidence.risk
      : null);
  const resolvedPool =
    initialPool ??
    (risk?.mint ? evidence?.poolsByMint?.[risk.mint.trim()] : undefined) ??
    null;

  const rawJup =
    (targetMint ? evidence?.jupiterByMint?.[targetMint]?.quote : undefined) ??
    (evidence?.jupiter?.quote &&
    (!targetMint || evidence.jupiter.quote.outputMint.trim() === targetMint)
      ? evidence.jupiter.quote
      : null);
  const jup =
    rawJup && (!targetMint || rawJup.outputMint.trim() === targetMint) ? rawJup : null;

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

  const jupUnroutable =
    jup !== null &&
    jup.source === "amm-fallback" &&
    Number(jup.outAmount ?? "0") <= 0;

  const jupiterImpactPct =
    jup !== null && !jupUnroutable
      ? Number.isFinite(jup.jupiterPriceImpactPct)
        ? jup.jupiterPriceImpactPct
        : jup.priceImpactPct
      : null;

  const poolTxns24h =
    resolvedPool && (resolvedPool.buys24h > 0 || resolvedPool.sells24h > 0)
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
    volume24hUsd: resolvedPool && resolvedPool.volume24hUsd > 0 ? resolvedPool.volume24hUsd : null,
    txns24h: poolTxns24h,
    jupiterImpactPct,
    isHoneypot: risk?.coingecko.isHoneypot ?? null,
    noSellLiquidity: jupUnroutable,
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
