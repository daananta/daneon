import Decimal from "decimal.js";
import type { TokenSafetyIntel } from "./types";
import type { SolanaMintOnChainIntel } from "./solana-onchain";
import { CONCENTRATION } from "./market-risk/policy";
import {
  SOL_MINT,
  MAJOR_ECOSYSTEM_MINTS,
  NATIVE_SOLANA_LST_MINTS,
  REGULATED_CUSTODY_FREEZE_MINTS,
  REGULATED_STABLE_AND_RWA_MINTS,
  TRUSTED_BRIDGED_AND_LST_MINTS,
  detectTokenImpersonation,
} from "./solana-assets";

const MODELED_DEPTH = 0.42;

/** Invert the same total fee plus impact model at 100 bps, flooring to a USD cent. */
export function modeledOrderCapUsd(reserve: number, bps: number | null) {
  if (bps == null || !Number.isFinite(bps) || bps < 0 || !Number.isFinite(reserve) || reserve < 0) return null;
  if (bps >= 100 || reserve === 0) return 0;
  return new Decimal(reserve).times(MODELED_DEPTH).times(new Decimal(100).minus(bps))
    .div(new Decimal(9900).plus(bps)).toDecimalPlaces(2, Decimal.ROUND_DOWN).toNumber();
}

/**
 * Single-pool constant-product AMM slippage estimate:
 * size / (0.42 * poolReserveUsd + size) * 100 + feeBps / 100
 */
export function computeSinglePoolImpactPct(
  orderSizeUsd: number,
  poolReserveUsd: number,
  feeBps: number
): number {
  const safeSize = Math.max(0, orderSizeUsd);
  if (safeSize <= 0) return 0;
  // Dead / zero-liquidity pool has no executable depth -> extreme impact
  if (!Number.isFinite(poolReserveUsd) || poolReserveUsd <= 0) {
    return 99.99;
  }
  const effectiveDepth = poolReserveUsd * MODELED_DEPTH;
  const feePct = Math.max(0, feeBps) / 100;
  const priceImpactPct = (safeSize / (effectiveDepth + safeSize)) * 100;
  return Math.min(99.99, priceImpactPct + feePct);
}

export interface SolanaCriticalAlert {
  level: "danger" | "warn" | "ok";
  title: string;
  detail: string;
}

export interface UnifiedSolanaRiskSummary {
  riskScore: number;
  verdict: "Clean" | "Caution" | "High Risk";
  criticalAlerts: SolanaCriticalAlert[];
}

function shortAddress(addr: string | null | undefined): string {
  if (!addr) return "unknown";
  return addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

export function parseCoinGeckoAuthorityFlag(
  val: string | null | undefined,
): boolean | null {
  if (val === null || val === undefined) return null;
  const lower = val.trim().toLowerCase();
  if (!lower) return null;
  if (
    lower === "no" ||
    lower === "false" ||
    lower === "none" ||
    lower === "revoked" ||
    lower === "disabled" ||
    lower === "null"
  ) {
    return false;
  }
  return true;
}

function isCoinGeckoAuthorityActive(val: string | null | undefined): boolean {
  return parseCoinGeckoAuthorityFlag(val) === true;
}

export interface PreTradeCheckItem {
  id: "mint" | "freeze" | "token2022" | "top10" | "liquidity" | "slippage";
  status: "pass" | "warn" | "fail";
  critical?: boolean;
  labelVi: string;
  labelEn: string;
  detailVi: string;
  detailEn: string;
}

export interface PreTradeVerdictSummary {
  level: "safe" | "caution" | "danger";
  passedCount: number;
  warnCount: number; // strictly status === "warn"
  failedCount: number; // strictly status === "fail"
  totalCount: number; // 6
  checks: PreTradeCheckItem[];
  effectiveSlippagePct: number;
  maxLossUsd: number; // reflects BOTH price drop AND real slippage!
}

export function formatPreTradeVerdictBadge(
  level: PreTradeVerdictSummary["level"],
  isVi: boolean,
): string {
  if (level === "danger") return isVi ? "🔴 NGUY HIỂM" : "🔴 HIGH RISK";
  if (level === "caution") return isVi ? "🟡 CẨN TRỌNG" : "🟡 CAUTION";
  return isVi ? "🟢 AN TOÀN" : "🟢 SAFE";
}

export function formatPreTradeVerdictSummary(
  verdict: Pick<PreTradeVerdictSummary, "level" | "passedCount" | "warnCount" | "failedCount" | "totalCount">,
  isVi: boolean,
): string {
  if (verdict.level === "danger") {
    const n = Math.max(1, verdict.failedCount);
    return isVi
      ? `${n} rủi ro nghiêm trọng`
      : `${n} critical ${n === 1 ? "risk" : "risks"}`;
  }
  if (verdict.level === "caution") {
    const n = Math.max(1, verdict.warnCount);
    return isVi
      ? `${n} lưu ý cần biết`
      : `${n} ${n === 1 ? "warning" : "warnings"} to note`;
  }
  return isVi
    ? `Đạt ${verdict.passedCount}/${verdict.totalCount} kiểm tra`
    : `Passed ${verdict.passedCount}/${verdict.totalCount} checks`;
}

export function formatPreTradeVerdictHeadline(
  verdict: Pick<PreTradeVerdictSummary, "level" | "passedCount" | "warnCount" | "failedCount" | "totalCount">,
  isVi: boolean,
): string {
  return `${formatPreTradeVerdictBadge(verdict.level, isVi)} · ${formatPreTradeVerdictSummary(verdict, isVi)}`;
}

function formatCompactTvl(tvlUsd: number): string {
  if (tvlUsd >= 1_000_000_000) return `$${(tvlUsd / 1_000_000_000).toFixed(2)}B`;
  if (tvlUsd >= 1_000_000) return `$${(tvlUsd / 1_000_000).toFixed(2)}M`;
  if (tvlUsd >= 1_000) return `$${(tvlUsd / 1_000).toFixed(1)}K`;
  return `$${Math.round(tvlUsd).toLocaleString("en-US")}`;
}

export function evaluatePreTradeVerdict(input: {
  baseMint?: string | null;
  baseSymbol?: string | null;
  mintAuthorityActive?: boolean | null;
  freezeAuthorityActive?: boolean | null;
  isToken2022?: boolean;
  hasPermanentDelegate?: boolean;
  transferFeeBps?: number;
  hasTransferHook?: boolean;
  hasTransferHookAuthority?: boolean;
  isPaused?: boolean;
  defaultAccountStateFrozen?: boolean;
  hasMintCloseAuthority?: boolean;
  hasConfigurableTransferFeeAuthority?: boolean;
  top10Pct?: number | null;
  tvlUsd?: number | null;
  volume24hUsd?: number | null;
  txns24h?: number | null;
  jupiterImpactPct?: number | null;
  isHoneypot?: boolean | null;
  noSellLiquidity?: boolean;
  tradeAmountUsd?: number;
  stopLossPct?: number; // default 20
}): PreTradeVerdictSummary {
  const cleanMint = input.baseMint?.trim() ?? "";
  const looksLikeRealMint = cleanMint.length >= 32;
  const isNativeSol = cleanMint === SOL_MINT;
  const impersonation = detectTokenImpersonation(input.baseSymbol, cleanMint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;

  const tvl =
    input.tvlUsd !== null &&
    input.tvlUsd !== undefined &&
    Number.isFinite(input.tvlUsd)
      ? Math.max(0, Number(input.tvlUsd))
      : null;
  const tradeAmountForSlippage = Math.max(
    0,
    Number.isFinite(input.tradeAmountUsd ?? NaN) ? Number(input.tradeAmountUsd) : 1_000,
  );
  const hasExplicitJupiterImpact =
    input.jupiterImpactPct !== null &&
    input.jupiterImpactPct !== undefined &&
    Number.isFinite(input.jupiterImpactPct);
  const estimatedImpactFromTvl =
    !hasExplicitJupiterImpact && tvl !== null
      ? computeSinglePoolImpactPct(tradeAmountForSlippage, tvl, 25)
      : null;
  const hasVerifiableImpact = hasExplicitJupiterImpact || estimatedImpactFromTvl !== null;
  const effectiveSlippagePct = Math.max(
    0,
    Math.min(
      99.99,
      hasExplicitJupiterImpact
        ? Number(input.jupiterImpactPct)
        : estimatedImpactFromTvl !== null
          ? estimatedImpactFromTvl
          : 0,
    ),
  );
  const txns24h =
    input.txns24h !== null &&
    input.txns24h !== undefined &&
    Number.isFinite(input.txns24h)
      ? Math.max(0, Math.round(Number(input.txns24h)))
      : null;

  // Strict mint-verified classification: never trust ticker string alone when mint is missing/invalid,
  // and NEVER downgrade active Mint Authority or >=80% Top-10 based on spoofable TVL/volume thresholds.
  const isRegulatedStableOrRwa =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_STABLE_AND_RWA_MINTS.has(cleanMint);

  const isRegulatedCustodyFreeze =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_CUSTODY_FREEZE_MINTS.has(cleanMint);

  const isNativeSolanaLst =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    NATIVE_SOLANA_LST_MINTS.has(cleanMint);

  const isTrustedBridgedOrLst =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    TRUSTED_BRIDGED_AND_LST_MINTS.has(cleanMint);

  const isInstitutionalOrBridged =
    isRegulatedStableOrRwa || isTrustedBridgedOrLst;

  const isMajorEcosystemOrInstitutional =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    (isNativeSol ||
      isInstitutionalOrBridged ||
      MAJOR_ECOSYSTEM_MINTS.has(cleanMint));

  const checks: PreTradeCheckItem[] = [];

  // 1. Mint Authority (Quyền phát hành)
  if (isNativeSol || input.mintAuthorityActive === false) {
    checks.push({
      id: "mint",
      status: "pass",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: isNativeSol ? "SOL gốc (Native Wrapped SOL)" : "Đã hủy vĩnh viễn (Revoked)",
      detailEn: isNativeSol ? "Native Wrapped SOL" : "Revoked on-chain",
    });
  } else if (input.mintAuthorityActive === true) {
    if (isNativeSolanaLst) {
      checks.push({
        id: "mint",
        status: "pass",
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi:
          "Đang bật — Stake Pool PDA gốc của Solana (tự động phát hành/đốt theo SOL stake on-chain, không phải lưu ký tập trung)",
        detailEn:
          "Enabled — native Solana Stake Pool PDA (programmatically mints/burns against staked SOL, non-custodial)",
      });
    } else if (isInstitutionalOrBridged) {
      checks.push({
        id: "mint",
        status: "warn",
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi:
          "Đang bật — đặc trưng của token cầu nối/bảo chứng tổ chức (lưu ý rủi ro cầu nối/lưu ký, không phải rug thanh khoản)",
        detailEn:
          "Active — standard for bridged/institutional/RWA assets (bridge/custody risk, not a liquidity rug)",
      });
    } else {
      checks.push({
        id: "mint",
        status: "fail",
        critical: true,
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi: "Đang bật trên token chưa xác minh — nguy cơ in vô hạn xả rug",
        detailEn: "Active on unverified token — unlimited supply mint & rug-pull risk",
      });
    }
  } else {
    checks.push({
      id: "mint",
      status: "warn",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 2. Freeze Authority (Quyền đóng băng)
  if (isNativeSol || input.freezeAuthorityActive === false) {
    checks.push({
      id: "freeze",
      status: "pass",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: isNativeSol ? "SOL gốc (không đóng băng)" : "Mint không còn quyền đóng băng",
      detailEn: isNativeSol ? "Native SOL (non-freezable)" : "No freeze authority on this mint",
    });
  } else if (input.freezeAuthorityActive === true) {
    if (isRegulatedCustodyFreeze) {
      checks.push({
        id: "freeze",
        status: "warn",
        labelVi: "Quyền đóng băng (Freeze)",
        labelEn: "Freeze Authority",
        detailVi: isRegulatedStableOrRwa
          ? "Đang bật — bắt buộc theo quy định pháp lý của Stablecoin/RWA (lưu ý rủi ro lưu ký tổ chức)"
          : "Đang bật — đặc trưng lưu ký tổ chức của tài sản bảo chứng (vd cbBTC/WBTC — lưu ý rủi ro lưu ký, không phải rug)",
        detailEn: isRegulatedStableOrRwa
          ? "Active — regulatory compliance requirement for Stablecoin/RWA (institutional freeze control)"
          : "Active — regulated institutional custody standard (e.g. cbBTC/WBTC — custody risk, not a rug)",
      });
    } else {
      checks.push({
        id: "freeze",
        status: "fail",
        critical: true,
        labelVi: "Quyền đóng băng (Freeze)",
        labelEn: "Freeze Authority",
        detailVi: "Đang bật trên token lạ/chưa xác minh — nguy cơ khóa ví không cho bán",
        detailEn: "Active on unverified token — wallets can be frozen to block sells",
      });
    }
  } else {
    checks.push({
      id: "freeze",
      status: "warn",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 3. Token-2022 Extensions (Paused / DefaultFrozen / TransferHook / PermanentDelegate / TransferFee / CloseAuth) & Canonical Authenticity
  const feeBps = Math.max(
    0,
    Number.isFinite(input.transferFeeBps ?? NaN) ? Number(input.transferFeeBps) : 0,
  );
  const feePctStr = (feeBps / 100).toFixed(2);
  if (hasImpersonation) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Xác thực hợp đồng & Token-2022",
      labelEn: "Contract & Token-2022",
      detailVi:
        impersonation.reasonVi ??
        `Token giả mạo ký hiệu ${impersonation.normalizedSymbol} với mint không chính chủ`,
      detailEn:
        impersonation.reasonEn ??
        `Impersonates canonical ${impersonation.normalizedSymbol} with a non-canonical mint`,
    });
  } else if (input.isPaused === true) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 đang bị tạm dừng giao dịch (PausableConfig paused) — không thể chuyển/bán",
      detailEn: "Token-2022 transfers are paused (PausableConfig.paused) — exits are blocked",
    });
  } else if (input.defaultAccountStateFrozen === true) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "DefaultAccountState = Frozen — tài khoản mới tự động bị đóng băng",
      detailEn: "DefaultAccountState is Frozen — new holder accounts start frozen",
    });
  } else if (input.hasTransferHook === true && !isRegulatedStableOrRwa) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 gắn TransferHook tùy biến — có thể chặn lệnh bán hoặc áp điều kiện ẩn",
      detailEn: "Active Token-2022 TransferHook program — can block sells or enforce hidden rules",
    });
  } else if (feeBps >= 500) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Thuế chuyển ẩn quá cao (${feePctStr}% ≥ 5%)`,
      detailEn: `Excessive hidden transfer tax (${feePctStr}% ≥ 5%)`,
    });
  } else if (input.hasPermanentDelegate) {
    if (isRegulatedStableOrRwa) {
      checks.push({
        id: "token2022",
        status: "warn",
        labelVi: "Hợp đồng Token-2022",
        labelEn: "Token-2022 Contract",
        detailVi:
          feeBps > 0
            ? `Token-2022 RWA có PermanentDelegate & phí chuyển ${feePctStr}% — cơ chế lưu ký tuân thủ pháp lý`
            : "Token-2022 RWA có PermanentDelegate — cơ chế lưu ký tuân thủ pháp lý (lưu ý rủi ro lưu ký tổ chức)",
        detailEn:
          feeBps > 0
            ? `Regulated RWA Token-2022 PermanentDelegate & ${feePctStr}% fee — legal compliance custody control`
            : "Regulated RWA Token-2022 PermanentDelegate — legal compliance custody control (institutional custody risk)",
      });
    } else {
      checks.push({
        id: "token2022",
        status: "fail",
        critical: true,
        labelVi: "Hợp đồng Token-2022",
        labelEn: "Token-2022 Contract",
        detailVi: "Token lạ bật PermanentDelegate — có thể tự ý thu hồi token khỏi ví",
        detailEn: "Unverified token has PermanentDelegate active — issuer can claw back tokens",
      });
    }
  } else if (input.hasTransferHook === true && isRegulatedStableOrRwa) {
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 RWA có TransferHook tuân thủ pháp lý — lưu ý kiểm soát chuyển khoản của tổ chức phát hành",
      detailEn: "Regulated RWA Token-2022 compliance TransferHook — issuer transfer rules apply",
    });
  } else if (feeBps > 0) {
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Phí chuyển Token-2022 ${feePctStr}% (< 5% — tính thêm vào chi phí vào/ra lệnh)`,
      detailEn: `Token-2022 transfer fee ${feePctStr}% (< 5% — factor into entry/exit cost)`,
    });
  } else if (
    input.hasTransferHookAuthority ||
    input.hasMintCloseAuthority ||
    input.hasConfigurableTransferFeeAuthority
  ) {
    const extFlags: string[] = [];
    if (input.hasTransferHookAuthority) extFlags.push("TransferHookAuthority");
    if (input.hasMintCloseAuthority) extFlags.push("MintCloseAuthority");
    if (input.hasConfigurableTransferFeeAuthority) extFlags.push("TransferFeeConfigAuthority");
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Token-2022 còn quyền mở rộng (${extFlags.join(", ")}) — tổ chức phát hành có thể thay đổi cấu hình sau này`,
      detailEn: `Token-2022 retains mutable authority (${extFlags.join(", ")}) — issuer can modify transfer rules later`,
    });
  } else {
    checks.push({
      id: "token2022",
      status: "pass",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: input.isToken2022
        ? "Không phát hiện PermanentDelegate, hook hay phí chuyển"
        : "Token SPL tiêu chuẩn",
      detailEn: input.isToken2022
        ? "No permanent delegate, hook or transfer fee detected"
        : "Standard SPL token",
    });
  }

  // 4. Top-10 Holder Concentration (Tập trung Top 10 ví)
  const top10 =
    input.top10Pct !== null &&
    input.top10Pct !== undefined &&
    Number.isFinite(input.top10Pct)
      ? Math.max(0, Math.min(100, input.top10Pct))
      : null;
  if (isNativeSol) {
    checks.push({
      id: "top10",
      status: "pass",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi:
        top10 !== null
          ? `Tỷ trọng Top 10 tài khoản WSOL (${top10.toFixed(1)}%)`
          : "SOL gốc (Native Wrapped SOL)",
      detailEn:
        top10 !== null
          ? `Top 10 WSOL accounts (${top10.toFixed(1)}%)`
          : "Native Wrapped SOL",
    });
  } else if (top10 === null) {
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: "Chưa có dữ liệu phân bổ Top 10",
      detailEn: "Top-10 holder share unavailable",
    });
  } else if (top10 >= CONCENTRATION.high) {
    if (isMajorEcosystemOrInstitutional) {
      checks.push({
        id: "top10",
        status: "warn",
        labelVi: "Tập trung Top 10 ví",
        labelEn: "Top-10 Concentration",
        detailVi: `Top 10 nắm ${top10.toFixed(1)}% · Có thể bao gồm ví sàn hoặc lưu ký`,
        detailEn: `Top 10 hold ${top10.toFixed(1)}% · May include exchange or custody accounts`,
      });
    } else {
      checks.push({
        id: "top10",
        status: "fail",
        critical: true,
        labelVi: "Tập trung Top 10 ví",
        labelEn: "Top-10 Concentration",
        detailVi: `Tập trung cao · Top 10 nắm ${top10.toFixed(1)}% nguồn cung token chưa xác minh`,
        detailEn: `High concentration · Top 10 hold ${top10.toFixed(1)}% of supply on unverified token`,
      });
    }
  } else if (top10 >= CONCENTRATION.elevated) {
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: isMajorEcosystemOrInstitutional
        ? `Top 10 nắm ${top10.toFixed(1)}% (bao gồm ví sàn/cầu nối/vault thanh khoản)`
        : `Tập trung trung bình–cao (${top10.toFixed(1)}% nguồn cung)`,
      detailEn: isMajorEcosystemOrInstitutional
        ? `Top 10 hold ${top10.toFixed(1)}% (includes exchange/bridge/liquidity vaults)`
        : `Moderate-to-high concentration (${top10.toFixed(1)}% of supply)`,
    });
  } else {
    checks.push({
      id: "top10",
      status: "pass",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: `Top 10 nắm ${top10.toFixed(1)}% · ngưỡng 40%`,
      detailEn: `Top 10 hold ${top10.toFixed(1)}% · threshold 40%`,
    });
  }

  // 5. Pool Liquidity & Wash-Trade (Thanh khoản TVL & Giao dịch 24h)
  const hasLiveJupiterCleanRoute =
    hasExplicitJupiterImpact &&
    effectiveSlippagePct < 2.0 &&
    input.noSellLiquidity !== true &&
    input.isHoneypot !== true;
  const isLowSinglePoolActivity = txns24h !== null && txns24h < 30;
  const isInstitutionalQuietPoolWithCleanJupiter =
    isInstitutionalOrBridged &&
    isLowSinglePoolActivity &&
    hasLiveJupiterCleanRoute;
  const isThinTvlFail =
    tvl !== null &&
    tvl < 10_000 &&
    !(isInstitutionalOrBridged && hasLiveJupiterCleanRoute);
  const isLowActivityFail =
    isLowSinglePoolActivity && !isInstitutionalQuietPoolWithCleanJupiter;
  if (isThinTvlFail || isLowActivityFail) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "fail",
      critical: true,
      labelVi: "Thanh khoản & hoạt động",
      labelEn: "Liquidity & Activity",
      detailVi: isThinTvlFail
        ? `Thanh khoản quá mỏng (TVL ${tvlText} < $10K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""}`
        : `Ít giao dịch trong pool (${txns24h} GD/24h < 30 · TVL ${tvlText})`,
      detailEn: isThinTvlFail
        ? `Critically thin liquidity (TVL ${tvlText} < $10K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""}`
        : `Low pool activity (${txns24h} txns/24h < 30 · TVL ${tvlText})`,
    });
  } else if (
    isInstitutionalQuietPoolWithCleanJupiter ||
    (isInstitutionalOrBridged && hasLiveJupiterCleanRoute && tvl !== null && tvl < 10_000)
  ) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "warn",
      labelVi: "Thanh khoản & hoạt động",
      labelEn: "Liquidity & Activity",
      detailVi: `Pool đơn lẻ ít giao dịch (${txns24h ?? 0} GD/24h · TVL ${tvlText}) — Jupiter định tuyến đa pool mượt (${effectiveSlippagePct.toFixed(2)}% trượt giá)`,
      detailEn: `Single pool has low 24h activity (${txns24h ?? 0} txns/24h · TVL ${tvlText}) — Jupiter routes cleanly across Solana liquidity (${effectiveSlippagePct.toFixed(2)}% impact)`,
    });
  } else if (
    isNativeSolanaLst &&
    tvl === null &&
    hasExplicitJupiterImpact &&
    effectiveSlippagePct < 0.5 &&
    input.noSellLiquidity !== true &&
    input.isHoneypot !== true
  ) {
    checks.push({
      id: "liquidity",
      status: "pass",
      labelVi: "Thanh khoản & hoạt động",
      labelEn: "Liquidity & Activity",
      detailVi: `LST gốc Solana — thanh khoản đa pool & Stake Pool sâu qua Jupiter (trượt giá ${effectiveSlippagePct.toFixed(2)}%)`,
      detailEn: `Native Solana LST — deep multi-pool & Stake Pool liquidity via Jupiter (${effectiveSlippagePct.toFixed(2)}% impact)`,
    });
  } else if (tvl === null || tvl < 100_000) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "warn",
      labelVi: "Thanh khoản & hoạt động",
      labelEn: "Liquidity & Activity",
      detailVi:
        tvl !== null
          ? `Thanh khoản trung bình (TVL ${tvlText} trong vùng $10K–$100K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""}`
          : isNativeSolanaLst
            ? "LST gốc Solana — chưa tải TVL pool đơn lẻ (kiểm tra báo giá Jupiter)"
            : "Chưa có dữ liệu thanh khoản (TVL) của pool",
      detailEn:
        tvl !== null
          ? `Moderate liquidity (TVL ${tvlText} in $10K–$100K range)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""}`
          : isNativeSolanaLst
            ? "Native Solana LST — single-pool TVL unavailable (verify via Jupiter quote)"
            : "Pool TVL data unavailable",
    });
  } else {
    checks.push({
      id: "liquidity",
      status: "pass",
      labelVi: "Thanh khoản & hoạt động",
      labelEn: "Liquidity & Activity",
      detailVi: `Thanh khoản pool ${formatCompactTvl(tvl)}${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""}`,
      detailEn: `Pool liquidity ${formatCompactTvl(tvl)}${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""}`,
    });
  }

  // 6. Quoted price impact and sellability. Keep the legacy check id.
  const slipText = `${effectiveSlippagePct.toFixed(2)}%`;
  const isEstimatedTvlFallback = !hasExplicitJupiterImpact && estimatedImpactFromTvl !== null;
  const slipLabelVi = isEstimatedTvlFallback
    ? "Tác động giá AMM ước tính"
    : "Tác động giá Jupiter";
  const slipLabelEn = isEstimatedTvlFallback
    ? "Estimated AMM impact"
    : "Jupiter price impact";
  if (
    input.isHoneypot === true ||
    input.noSellLiquidity === true ||
    hasImpersonation ||
    effectiveSlippagePct >= 10
  ) {
    checks.push({
      id: "slippage",
      status: "fail",
      critical: true,
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi:
        input.isHoneypot === true
          ? "Cảnh báo Honeypot — không thể bán thoát lệnh"
          : input.noSellLiquidity === true
            ? "Không có thanh khoản bán khả dụng trên Jupiter"
            : hasImpersonation
              ? `Token giả mạo (${slipText}) — từ chối định tuyến an toàn`
              : isEstimatedTvlFallback
                ? `Tác động giá ước tính theo TVL cực lớn (${slipText} ≥ 10% — chờ báo giá Jupiter)`
                : `Tác động giá Jupiter cực lớn (${slipText} ≥ 10%)`,
      detailEn:
        input.isHoneypot === true
          ? "Honeypot flagged — sell exits may fail"
          : input.noSellLiquidity === true
            ? "No executable sell liquidity on Jupiter"
            : hasImpersonation
              ? `Spoofed token (${slipText}) — unsafe execution route`
              : isEstimatedTvlFallback
                ? `Extreme AMM TVL-estimated impact (${slipText} ≥ 10% — awaiting Jupiter quote)`
                : `Extreme Jupiter price impact (${slipText} ≥ 10%)`,
    });
  } else if (!hasVerifiableImpact) {
    checks.push({
      id: "slippage",
      status: "warn",
      labelVi: "Tác động giá Jupiter",
      labelEn: "Jupiter price impact",
      detailVi: "Chưa lấy được báo giá Jupiter — chưa xác minh tác động giá",
      detailEn: "Jupiter quote unavailable — live price impact unverified",
    });
  } else if (effectiveSlippagePct >= 1.5) {
    checks.push({
      id: "slippage",
      status: "warn",
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi: isEstimatedTvlFallback
        ? `Ước tính theo TVL đáng kể (${slipText} trong vùng 1.5% – <10% — chờ báo giá Jupiter)`
        : `Tác động giá đáng kể (${slipText} trong vùng 1.5% – <10%)`,
      detailEn: isEstimatedTvlFallback
        ? `Elevated AMM TVL estimate (${slipText} in 1.5% – <10% — awaiting Jupiter quote)`
        : `Elevated price impact (${slipText} in 1.5% – <10% range)`,
    });
  } else {
    checks.push({
      id: "slippage",
      status: "pass",
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi: isEstimatedTvlFallback
        ? `Ước tính theo TVL thấp (${slipText} < 1.5% — chờ báo giá Jupiter)`
        : `Tác động giá thấp (${slipText} < 1.5%)`,
      detailEn: isEstimatedTvlFallback
        ? `Low AMM TVL estimate (${slipText} < 1.5% — awaiting Jupiter quote)`
        : `Low price impact (${slipText} < 1.5%)`,
    });
  }

  if (isEstimatedTvlFallback) {
    const check = checks.find(item => item.id === "slippage");
    if (check) {
      check.detailVi += " · Giả định độ sâu 42% TVL và phí 25 bp.";
      check.detailEn += " · Assumes depth of 42% of TVL and a 25 bp fee.";
    }
  }

  // Pure 3-tier checklist derivation — 100% transparent, zero arbitrary /100 scoring
  const passedCount = checks.filter((c) => c.status === "pass").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const failedCount = checks.filter((c) => c.status === "fail").length;
  const level: PreTradeVerdictSummary["level"] =
    failedCount > 0 ? "danger" : warnCount > 0 ? "caution" : "safe";

  const tradeAmountUsd = Math.max(
    0,
    Number.isFinite(input.tradeAmountUsd ?? NaN) ? Number(input.tradeAmountUsd) : 1_000,
  );
  const stopLossPct = Math.max(
    0,
    Math.min(
      100,
      Number.isFinite(input.stopLossPct ?? NaN) ? Number(input.stopLossPct) : 20,
    ),
  );
  const slipFrac = Math.min(1, effectiveSlippagePct / 100);
  const transferFeeFrac = Math.min(1, feeBps / 10_000);
  const frictionFrac = Math.min(1, slipFrac + transferFeeFrac);
  const slFrac = stopLossPct / 100;
  const maxLossUsd = Number(
    (tradeAmountUsd * Math.min(1, frictionFrac + (1 - frictionFrac) * slFrac)).toFixed(2),
  );

  return {
    level,
    passedCount,
    warnCount,
    failedCount,
    totalCount: checks.length,
    checks,
    effectiveSlippagePct: Number(effectiveSlippagePct.toFixed(4)),
    maxLossUsd,
  };
}

export function evaluateUnifiedSolanaRisk(
  onChain: SolanaMintOnChainIntel,
  coingecko: TokenSafetyIntel,
  options?: { jupiterImpactPct?: number | null },
): UnifiedSolanaRiskSummary {
  const alerts: SolanaCriticalAlert[] = [];
  const cleanMint = (onChain.mint || coingecko.mint || "").trim();
  const looksLikeRealMint = cleanMint.length >= 32;
  const isNativeSolMint = cleanMint === SOL_MINT;
  const impersonation = detectTokenImpersonation(coingecko.symbol, cleanMint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;

  const isRegulatedStableOrRwa =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_STABLE_AND_RWA_MINTS.has(cleanMint);
  const isRegulatedCustodyFreeze =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_CUSTODY_FREEZE_MINTS.has(cleanMint);
  const isNativeSolanaLst =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    NATIVE_SOLANA_LST_MINTS.has(cleanMint);
  const isTrustedBridgedOrLst =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    TRUSTED_BRIDGED_AND_LST_MINTS.has(cleanMint);
  const isInstitutionalOrBridged = isRegulatedStableOrRwa || isTrustedBridgedOrLst;
  const isMajorEcosystemOrInstitutional =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    (isNativeSolMint ||
      isInstitutionalOrBridged ||
      MAJOR_ECOSYSTEM_MINTS.has(cleanMint));

  if (hasImpersonation) {
    alerts.push({
      level: "danger",
      title: "Token Impersonation Detected",
      detail:
        impersonation.reasonEn ||
        `Impersonates canonical ${impersonation.normalizedSymbol} with a non-canonical mint.`,
    });
  }

  // 1. Token program & Token-2022 extensions
  if (onChain.ok) {
    if (onChain.tokenProgram === "spl-token") {
      alerts.push({
        level: "ok",
        title: "Standard SPL Token Program",
        detail:
          "Classic SPL Token bytecode (Tokenkeg…) — no Token-2022 transfer fees, hooks, or permanent delegates.",
      });
    } else if (onChain.tokenProgram === "token-2022") {
      const extCount = onChain.extensions.extensionNames.length;
      alerts.push({
        level: extCount > 0 ? "warn" : "ok",
        title: `Token-2022 Program (${extCount} extension${extCount === 1 ? "" : "s"})`,
        detail:
          extCount > 0
            ? `Active mint extensions: ${onChain.extensions.extensionNames.join(", ")}.`
            : "Token-2022 mint with no active transfer extensions detected.",
      });
    }

    const ext = onChain.extensions;
    if (ext.permanentDelegate) {
      alerts.push({
        level: isRegulatedStableOrRwa ? "warn" : "danger",
        title: isRegulatedStableOrRwa
          ? "Regulated RWA Permanent Delegate"
          : "Token-2022 Permanent Delegate Active",
        detail: isRegulatedStableOrRwa
          ? `Delegate ${shortAddress(ext.permanentDelegate)} is enabled for regulated RWA compliance custody (custody risk, not an unverified rug pull).`
          : `Delegate ${shortAddress(ext.permanentDelegate)} can transfer or burn tokens from any holder wallet without approval.`,
      });
    }

    if (ext.transferFeeConfig) {
      const feeBps = ext.transferFeeConfig.transferFeeBasisPoints;
      if (feeBps > 0) {
        const feePct = (feeBps / 100).toFixed(2);
        alerts.push({
          level: feeBps >= 500 ? "danger" : "warn",
          title: `Token-2022 Transfer Fee (${feePct}%)`,
          detail: `Every on-chain transfer/swap withholds ${feeBps} bps (max fee raw ${ext.transferFeeConfig.maximumFee}), adding hidden slippage and draining LP fee yield.`,
        });
      } else if (ext.transferFeeConfig.configAuthority) {
        alerts.push({
          level: "warn",
          title: "Configurable Transfer Fee (0 bps currently)",
          detail: `Fee authority ${shortAddress(ext.transferFeeConfig.configAuthority)} can activate a protocol-level transfer tax in future epochs.`,
        });
      }
    }

    if (ext.transferHook) {
      if (ext.transferHook.programId) {
        alerts.push({
          level: isRegulatedStableOrRwa ? "warn" : "danger",
          title: isRegulatedStableOrRwa
            ? "Regulated RWA Transfer Hook"
            : "Active Token-2022 Transfer Hook",
          detail: isRegulatedStableOrRwa
            ? `Regulated issuer compliance hook ${shortAddress(ext.transferHook.programId)} executes on transfer (standard for regulated RWA/stablecoins).`
            : `Custom hook program ${shortAddress(ext.transferHook.programId)} executes on every transfer — can enforce whitelists or block sells.`,
        });
      } else if (ext.transferHook.authority) {
        alerts.push({
          level: "warn",
          title: "Transfer Hook Authority Retained",
          detail: `No hook program is currently attached, but authority ${shortAddress(ext.transferHook.authority)} can set one later.`,
        });
      }
    }

    if (ext.defaultAccountState?.toLowerCase() === "frozen") {
      alerts.push({
        level: "danger",
        title: "Default Account State: Frozen",
        detail:
          "Newly created token accounts start frozen until explicitly thawed by the freeze authority.",
      });
    }

    if (ext.pausableConfig?.paused) {
      alerts.push({
        level: "danger",
        title: "Token-2022 Transfers Paused",
        detail: `Mint is currently paused via PausableConfig (${shortAddress(ext.pausableConfig.authority)}).`,
      });
    }

    if (ext.mintCloseAuthority) {
      alerts.push({
        level: "warn",
        title: "Mint Close Authority Set",
        detail: `Authority ${shortAddress(ext.mintCloseAuthority)} can close the mint account if supply reaches zero.`,
      });
    }
  } else {
    alerts.push({
      level: "warn",
      title: "Solana Mainnet RPC Unavailable",
      detail:
        onChain.error ||
        "Could not parse live mint bytecode; relying on CoinGecko on-chain intelligence.",
    });
  }

  // 2. Honeypot check (CoinGecko scanner)
  if (coingecko.isHoneypot === true) {
    alerts.push({
      level: "danger",
      title: "Honeypot Warning Triggered",
      detail:
        "CoinGecko on-chain security scanner flagged this token as a potential honeypot (sells may fail).",
    });
  }

  // 3. Mint & Freeze Authorities (authoritative on-chain RPC first, fallback to CoinGecko)
  const effectiveMintAuth = onChain.ok
    ? onChain.mintAuthority
    : isCoinGeckoAuthorityActive(coingecko.mintAuthority)
      ? coingecko.mintAuthority
      : null;

  if (effectiveMintAuth && !isNativeSolMint) {
    if (isNativeSolanaLst) {
      alerts.push({
        level: "ok",
        title: "Mint Authority: Native Solana Stake Pool PDA",
        detail: `Programmatic Stake Pool PDA (${shortAddress(effectiveMintAuth)}) mints/burns strictly against staked SOL on-chain (non-custodial).`,
      });
    } else {
      alerts.push({
        level: isInstitutionalOrBridged ? "warn" : "danger",
        title: isInstitutionalOrBridged
          ? "Mint Authority Active (Bridged / Institutional)"
          : "Mint Authority Active",
        detail: isInstitutionalOrBridged
          ? `Authority ${shortAddress(effectiveMintAuth)} manages bridged/institutional mint & burn (custody/bridge risk, not a liquidity rug).`
          : `Authority ${shortAddress(effectiveMintAuth)} can mint unlimited token supply and dilute holders.`,
      });
    }
  } else {
    alerts.push({
      level: "ok",
      title: "Mint Authority Revoked",
      detail: "Token supply is fixed on-chain — no arbitrary minting possible.",
    });
  }

  const effectiveFreezeAuth = onChain.ok
    ? onChain.freezeAuthority
    : isCoinGeckoAuthorityActive(coingecko.freezeAuthority)
      ? coingecko.freezeAuthority
      : null;

  if (effectiveFreezeAuth && !isNativeSolMint) {
    alerts.push({
      level: isRegulatedCustodyFreeze ? "warn" : "danger",
      title: isRegulatedCustodyFreeze
        ? "Freeze Authority Active (Regulated Custody / Stablecoin / RWA)"
        : "Freeze Authority Active",
      detail: isRegulatedCustodyFreeze
        ? `Authority ${shortAddress(effectiveFreezeAuth)} is required for regulated institutional custody (Stablecoin/RWA/cbBTC).`
        : `Authority ${shortAddress(effectiveFreezeAuth)} can freeze holder accounts and block exits or LP withdrawals.`,
    });
  } else {
    alerts.push({
      level: "ok",
      title: "Freeze Authority Disabled",
      detail: "Holder wallets cannot be arbitrarily frozen at the mint level.",
    });
  }

  // 4. Top-10 Holder Concentration (prefer exact on-chain RPC, fallback to CoinGecko)
  const top10Pct =
    onChain.top10SupplyPct !== null
      ? onChain.top10SupplyPct
      : coingecko.top10HolderPct;
  const top10Source =
    onChain.top10SupplyPct !== null ? "Solana RPC" : "CoinGecko";

  if (isNativeSolMint) {
    alerts.push({
      level: "ok",
      title: `Top 10 WSOL accounts${top10Pct !== null ? ` (${top10Pct.toFixed(1)}%)` : ""}`,
      detail:
        "WSOL accounts can include protocol vaults. These balances do not establish ownership of native SOL.",
    });
  } else if (top10Pct !== null) {
    if (top10Pct >= CONCENTRATION.high) {
      alerts.push({
        level: isMajorEcosystemOrInstitutional ? "warn" : "danger",
        title: `Concentrated Supply: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: isMajorEcosystemOrInstitutional
          ? `Top 10 accounts hold ${top10Pct.toFixed(1)}% (${top10Source}) · May include custody accounts.`
          : `Top 10 accounts control ${top10Pct.toFixed(1)}% of total supply (${top10Source}) · High concentration.`,
      });
    } else if (top10Pct >= CONCENTRATION.elevated) {
      alerts.push({
        level: "warn",
        title: `Elevated Concentration: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: `Top 10 accounts hold ${top10Pct.toFixed(1)}% of total supply (${top10Source}).`,
      });
    } else {
      alerts.push({
        level: "ok",
        title: `Top 10 hold ${top10Pct.toFixed(1)}% of supply`,
        detail: `Share of total supply (${top10Source}).`,
      });
    }
  }

  const jupImpact = options?.jupiterImpactPct;
  if (jupImpact !== null && jupImpact !== undefined && Number.isFinite(jupImpact) && jupImpact >= 10) {
    alerts.push({
      level: "danger",
      title: `Extreme Jupiter price impact (${jupImpact.toFixed(2)}%)`,
      detail: `Live Jupiter swap quote indicates ${jupImpact.toFixed(2)}% price impact — severe liquidity trap or unroutable market.`,
    });
  } else if (jupImpact !== null && jupImpact !== undefined && Number.isFinite(jupImpact) && jupImpact >= 1.5) {
    alerts.push({
      level: "warn",
      title: `Elevated Jupiter price impact (${jupImpact.toFixed(2)}%)`,
      detail: `Live Jupiter swap quote indicates ${jupImpact.toFixed(2)}% price impact — consider splitting order size.`,
    });
  }

  // 5. Anomalous Trades
  if (coingecko.anomalousTradesCount > 0) {
    alerts.push({
      level: "warn",
      title: `${coingecko.anomalousTradesCount} Anomalous Swap${coingecko.anomalousTradesCount === 1 ? "" : "s"} in Recent Tape`,
      detail:
        "CoinGecko flagged unusual trades in the recent sample. The flags do not establish the cause.",
    });
  }

  const severityRank: Record<SolanaCriticalAlert["level"], number> = {
    danger: 0,
    warn: 1,
    ok: 2,
  };
  alerts.sort((a, b) => severityRank[a.level] - severityRank[b.level]);

  const dangerCount = alerts.filter((a) => a.level === "danger").length;
  const warnCount = alerts.filter((a) => a.level === "warn").length;
  const verdict: UnifiedSolanaRiskSummary["verdict"] =
    coingecko.isHoneypot === true || hasImpersonation || dangerCount > 0
      ? "High Risk"
      : warnCount > 0
        ? "Caution"
        : "Clean";
  // Internal-only ordering hint derived strictly from verdict tier (never shown as /100 in UI)
  const riskScore = verdict === "High Risk" ? 20 : verdict === "Caution" ? 65 : 100;

  return {
    riskScore,
    verdict,
    criticalAlerts: alerts,
  };
}
