import type {
  ExecutionStepSpec,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import type { ProtocolSimulateResponse } from "@/lib/protocol-simulate";

export type LiveStepMetrics = ReturnType<typeof resolveLiveStepMetrics>;

export type ExpectedDeltaTone = "out" | "in" | "debt" | "neutral";

export interface ExpectedDeltaChip {
  text: string;
  tone: ExpectedDeltaTone;
}

export interface ExpectedStepBalanceDelta {
  prefix: string;
  chips: ExpectedDeltaChip[];
  isSimulated: boolean;
}

const STABLE_SET = new Set([
  "USDC",
  "USDT",
  "USDG",
  "USDS",
  "PYUSD",
  "FDUSD",
  "DAI",
  "UXD",
]);

function isStableSym(symbol: string | undefined): boolean {
  if (!symbol) return false;
  return STABLE_SET.has(symbol.trim().toUpperCase());
}

function cleanSym(symbol: string | undefined, fallback = "TOKEN"): string {
  const s = (symbol ?? "").trim();
  return s || fallback;
}

function formatQty(qty: number, isStable: boolean): string {
  if (!Number.isFinite(qty) || qty <= 0) return "0";
  if (isStable) {
    if (qty >= 100) {
      return Math.round(qty).toLocaleString("en-US");
    }
    return qty.toLocaleString("en-US", {
      minimumFractionDigits: qty >= 1 ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }
  if (qty >= 10_000) {
    return Math.round(qty).toLocaleString("en-US");
  }
  if (qty >= 100) {
    return qty.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  if (qty >= 1) {
    return qty.toLocaleString("en-US", { maximumFractionDigits: 3 });
  }
  if (qty >= 0.01) {
    return qty.toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  return qty.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function formatUsdApprox(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd >= 100) return `$${Math.round(usd).toLocaleString("en-US")}`;
  return `$${usd.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function formatSignedAsset(
  sign: "+" | "-",
  qty: number | null,
  usdFallback: number,
  symbol: string,
  suffix = "",
): string {
  const clean = cleanSym(symbol);
  const tail = suffix ? ` ${suffix}` : "";
  if (qty !== null && Number.isFinite(qty) && qty > 0) {
    return `${sign}${formatQty(qty, isStableSym(clean))} ${clean}${tail}`;
  }
  if (isStableSym(clean) && usdFallback > 0) {
    return `${sign}${formatQty(usdFallback, true)} ${clean}${tail}`;
  }
  return `${sign}~${formatUsdApprox(usdFallback)} ${clean}${tail}`;
}

function resolveQty(
  explicitQty: number | null | undefined,
  usdValue: number,
  priceUsd: number,
  symbol: string,
): number | null {
  if (typeof explicitQty === "number" && Number.isFinite(explicitQty) && explicitQty > 0) {
    return explicitQty;
  }
  if (isStableSym(symbol) && usdValue > 0) {
    return usdValue;
  }
  if (usdValue > 0 && Number.isFinite(priceUsd) && priceUsd > 0) {
    return usdValue / priceUsd;
  }
  return null;
}

export interface ComputeExpectedDeltaParams {
  step: ExecutionStepSpec;
  live: LiveStepMetrics;
  simResponse?: ProtocolSimulateResponse | null;
  inputPriceUsd: number;
  outputPriceUsd: number;
  collateralPriceUsd?: number;
  lpBasePriceUsd?: number;
  lpPrimarySym?: string;
  lpSecondarySym?: string;
  lpBaseUsedUsd?: number;
  lpQuoteUsedUsd?: number;
  rangeTag?: string;
  protocolLabel?: string;
  upstreamJitoOutUi?: number | null;
  isAuditStep: boolean;
  isReserveStep: boolean;
  isKaminoSupplyStep: boolean;
  isKaminoBorrowStep: boolean;
  isKaminoRepayStep: boolean;
  isLpStep: boolean;
  isLpWithdrawStep: boolean;
  isUnstakeStep: boolean;
  isExternalManualStep: boolean;
  isVi: boolean;
}

/**
 * Computes trader-intuitive expected post-TX balance deltas (`-X asset` / `+Y asset`)
 * for every Stage 2 execution step, updating live at 0ms with sliders and upgrading
 * seamlessly to authoritative Dry-Run quote figures when available.
 */
export function computeExpectedStepBalanceDelta(
  params: ComputeExpectedDeltaParams,
): ExpectedStepBalanceDelta {
  const {
    step,
    live,
    simResponse,
    inputPriceUsd,
    outputPriceUsd,
    collateralPriceUsd = 0,
    lpBasePriceUsd = 0,
    lpPrimarySym = "SOL",
    lpSecondarySym = "USDC",
    lpBaseUsedUsd,
    lpQuoteUsedUsd,
    rangeTag = "",
    protocolLabel = "Kamino",
    upstreamJitoOutUi = null,
    isAuditStep,
    isReserveStep,
    isKaminoSupplyStep,
    isKaminoBorrowStep,
    isKaminoRepayStep,
    isLpStep,
    isLpWithdrawStep,
    isUnstakeStep,
    isExternalManualStep,
    isVi,
  } = params;

  const hasSimOut =
    typeof simResponse?.outAmountUi === "number" &&
    Number.isFinite(simResponse.outAmountUi) &&
    simResponse.outAmountUi > 0;
  const hasSimIn =
    typeof simResponse?.inAmountUi === "number" &&
    Number.isFinite(simResponse.inAmountUi) &&
    simResponse.inAmountUi > 0;
  const hasSimLp = Boolean(
    simResponse?.lpDepositSplit &&
      (simResponse.lpDepositSplit.baseTokenAmount > 0 ||
        simResponse.lpDepositSplit.quoteUsdAmount > 0),
  );
  const isSimulated = Boolean(
    (isLpStep && hasSimLp) || (!isLpStep && !isAuditStep && !isReserveStep && (hasSimOut || hasSimIn)),
  );

  const prefix = isSimulated
    ? isVi
      ? "Sau GD (mô phỏng):"
      : "After TX (sim):"
    : isVi
      ? "Dự kiến sau GD:"
      : "Est. after TX:";

  // 1. Read-only on-chain safety audit
  if (isAuditStep) {
    return {
      prefix: isVi ? "Dự kiến:" : "Est.:",
      chips: [
        {
          text: isVi
            ? "Không đổi số dư ví (chỉ đọc on-chain)"
            : "No wallet balance change (read-only)",
          tone: "neutral",
        },
      ],
      isSimulated: false,
    };
  }

  const amountUsd = Math.max(0, Number.isFinite(live.amountUsd) ? live.amountUsd : 0);
  const liveTokenQty =
    typeof live.tokenAmountUi === "number" && Number.isFinite(live.tokenAmountUi) && live.tokenAmountUi > 0
      ? live.tokenAmountUi
      : typeof step.tokenAmountUi === "number" && Number.isFinite(step.tokenAmountUi) && step.tokenAmountUi > 0
        ? step.tokenAmountUi
        : null;
  const liveTokenUnit = (live.tokenAmountUnit ?? step.tokenAmountUnit ?? "").trim().toUpperCase();

  // 2. Zero-allocation step
  if (amountUsd < 0.01 && !liveTokenQty) {
    return {
      prefix,
      chips: [
        {
          text: isVi ? "Bỏ qua ($0 phân bổ)" : "Skipped ($0 allocation)",
          tone: "neutral",
        },
      ],
      isSimulated: false,
    };
  }

  const inSym = cleanSym(step.inputSymbol, "USDC");
  const outSym = cleanSym(step.outputSymbol, inSym);
  const tokenMatchesIn =
    liveTokenQty !== null && (!liveTokenUnit || liveTokenUnit === inSym.toUpperCase());

  // 3. Hold / Cash Reserve
  if (isReserveStep) {
    const qty = resolveQty(tokenMatchesIn ? liveTokenQty : null, amountUsd, outputPriceUsd || inputPriceUsd, outSym);
    return {
      prefix,
      chips: [
        {
          text: isVi
            ? `Giữ nguyên ${formatSignedAsset("+", qty, amountUsd, outSym).slice(1)} trong ví`
            : `Keep ${formatSignedAsset("+", qty, amountUsd, outSym).slice(1)} in wallet`,
          tone: "neutral",
        },
      ],
      isSimulated: false,
    };
  }

  // 4. Lending Supply (Kamino / Marginfi / Drift — wallet -> protocol supply)
  const isExternalSupply =
    isExternalManualStep &&
    !isKaminoBorrowStep &&
    !isLpWithdrawStep &&
    !isKaminoRepayStep &&
    inSym.toUpperCase() === outSym.toUpperCase();
  if (isKaminoSupplyStep || isExternalSupply) {
    const qty = resolveQty(
      hasSimIn ? simResponse!.inAmountUi : tokenMatchesIn ? liveTokenQty : null,
      amountUsd,
      inputPriceUsd,
      inSym,
    );
    const protoTag = protocolLabel || "Kamino";
    return {
      prefix,
      chips: [
        {
          text: formatSignedAsset("-", qty, amountUsd, inSym, isVi ? "(ví)" : "(wallet)"),
          tone: "out",
        },
        {
          text: formatSignedAsset(
            "+",
            qty,
            amountUsd,
            inSym,
            isVi ? `(Gửi ${protoTag})` : `(${protoTag} Supply)`,
          ),
          tone: "in",
        },
      ],
      isSimulated,
    };
  }

  // 5. Lending Withdraw (Kamino / Marginfi / Drift — protocol supply -> wallet)
  const isDexProtocol =
    step.protocol === "orca" || step.protocol === "raydium" || step.protocol === "meteora";
  if (isLpWithdrawStep && !isDexProtocol) {
    const qty = resolveQty(
      hasSimOut ? simResponse!.outAmountUi : tokenMatchesIn ? liveTokenQty : null,
      amountUsd,
      outputPriceUsd || inputPriceUsd,
      outSym,
    );
    const protoTag = protocolLabel || "Kamino";
    return {
      prefix,
      chips: [
        {
          text: formatSignedAsset(
            "-",
            qty,
            amountUsd,
            outSym,
            isVi ? `(Gửi ${protoTag})` : `(${protoTag} Supply)`,
          ),
          tone: "neutral",
        },
        {
          text: formatSignedAsset("+", qty, amountUsd, outSym, isVi ? "(về ví)" : "(wallet)"),
          tone: "in",
        },
      ],
      isSimulated,
    };
  }

  // 6. Lending Repay (wallet -> debt reduction)
  if (isKaminoRepayStep) {
    const qty = resolveQty(
      hasSimIn ? simResponse!.inAmountUi : tokenMatchesIn ? liveTokenQty : null,
      amountUsd,
      inputPriceUsd,
      inSym,
    );
    return {
      prefix,
      chips: [
        {
          text: formatSignedAsset("-", qty, amountUsd, inSym, isVi ? "(ví)" : "(wallet)"),
          tone: "out",
        },
        {
          text: formatSignedAsset(
            "-",
            qty,
            amountUsd,
            inSym,
            isVi ? "nợ (Hạ LTV)" : "Debt (Lower LTV)",
          ),
          tone: "in",
        },
      ],
      isSimulated,
    };
  }

  // 7. Collateralize & Borrow (lock collateral + receive borrowed asset + incur debt)
  if (isKaminoBorrowStep) {
    const collatSym = cleanSym(live.collateralSymbol ?? step.collateralSymbol ?? inSym, "jitoSOL");
    const collatUsd = Math.max(0, live.collateralAmountUsd ?? step.collateralAmountUsd ?? 0);
    const collatQty = resolveQty(
      upstreamJitoOutUi ??
        (liveTokenQty !== null && (!liveTokenUnit || liveTokenUnit === collatSym.toUpperCase())
          ? liveTokenQty
          : null),
      collatUsd,
      collateralPriceUsd || inputPriceUsd,
      collatSym,
    );
    const borrowSym = outSym.toUpperCase() === inSym.toUpperCase() ? "USDC" : outSym;
    const borrowQty = resolveQty(
      hasSimOut ? simResponse!.outAmountUi : null,
      amountUsd,
      outputPriceUsd,
      borrowSym,
    );
    const chips: ExpectedDeltaChip[] = [];
    if (collatUsd > 0 || (collatQty !== null && collatQty > 0)) {
      chips.push({
        text: formatSignedAsset(
          "-",
          collatQty,
          collatUsd,
          collatSym,
          isVi ? "(thế chấp)" : "(collateral)",
        ),
        tone: "out",
      });
    }
    chips.push({
      text: formatSignedAsset("+", borrowQty, amountUsd, borrowSym, isVi ? "(về ví)" : "(wallet)"),
      tone: "in",
    });
    chips.push({
      text: isVi
        ? `Nợ ${formatSignedAsset("+", borrowQty, amountUsd, borrowSym)}`
        : `Debt ${formatSignedAsset("+", borrowQty, amountUsd, borrowSym)}`,
      tone: "debt",
    });
    return { prefix, chips, isSimulated };
  }

  // 8. CLMM LP Deposit (Orca / Raydium / Meteora)
  if (isLpStep) {
    const quoteUsd =
      hasSimLp && simResponse!.lpDepositSplit!.quoteUsdAmount > 0
        ? simResponse!.lpDepositSplit!.quoteUsdAmount
        : typeof lpQuoteUsedUsd === "number" && lpQuoteUsedUsd > 0
          ? lpQuoteUsedUsd
          : amountUsd * 0.5;
    const baseUsd =
      hasSimLp && simResponse!.lpDepositSplit!.baseTokenAmount > 0 && (lpBasePriceUsd || inputPriceUsd) > 0
        ? simResponse!.lpDepositSplit!.baseTokenAmount * (lpBasePriceUsd || inputPriceUsd)
        : typeof lpBaseUsedUsd === "number" && lpBaseUsedUsd > 0
          ? lpBaseUsedUsd
          : Math.max(0, amountUsd - quoteUsd);
    const baseQty = resolveQty(
      hasSimLp ? simResponse!.lpDepositSplit!.baseTokenAmount : null,
      baseUsd,
      lpBasePriceUsd || inputPriceUsd,
      lpPrimarySym,
    );
    const quoteQty = resolveQty(null, quoteUsd, isStableSym(lpSecondarySym) ? 1 : outputPriceUsd, lpSecondarySym);
    const lpTag = rangeTag ? ` (${rangeTag})` : "";
    const chips: ExpectedDeltaChip[] = [];
    if (baseUsd > 0.01 || (baseQty !== null && baseQty > 0)) {
      chips.push({
        text: formatSignedAsset("-", baseQty, baseUsd, lpPrimarySym),
        tone: "out",
      });
    }
    if (quoteUsd > 0.01 || (quoteQty !== null && quoteQty > 0)) {
      chips.push({
        text: formatSignedAsset("-", quoteQty, quoteUsd, lpSecondarySym),
        tone: "out",
      });
    }
    chips.push({
      text: `+LP ${lpPrimarySym}/${lpSecondarySym}${lpTag}`,
      tone: "in",
    });
    return { prefix, chips, isSimulated };
  }

  // 9. CLMM Remove LP (DEX LP -> wallet base + quote)
  if (isLpWithdrawStep && isDexProtocol) {
    const baseUsd = amountUsd * 0.5;
    const quoteUsd = amountUsd * 0.5;
    const baseQty = resolveQty(null, baseUsd, lpBasePriceUsd || inputPriceUsd, lpPrimarySym);
    const quoteQty = resolveQty(null, quoteUsd, isStableSym(lpSecondarySym) ? 1 : outputPriceUsd, lpSecondarySym);
    return {
      prefix,
      chips: [
        { text: `-LP ${lpPrimarySym}/${lpSecondarySym}`, tone: "neutral" },
        { text: formatSignedAsset("+", baseQty, baseUsd, lpPrimarySym), tone: "in" },
        { text: formatSignedAsset("+", quoteQty, quoteUsd, lpSecondarySym), tone: "in" },
      ],
      isSimulated,
    };
  }

  // 10. Liquid Stake / Unstake / Jupiter Swap / DCA / Trigger Swap
  const resolvedOutSym =
    step.actionKind === "stake" && outSym.toUpperCase() === inSym.toUpperCase()
      ? "jitoSOL"
      : isUnstakeStep && outSym.toUpperCase() === inSym.toUpperCase()
        ? "SOL"
        : outSym;
  const inQty = resolveQty(
    hasSimIn ? simResponse!.inAmountUi : tokenMatchesIn ? liveTokenQty : null,
    amountUsd,
    inputPriceUsd,
    inSym,
  );
  const outQty = resolveQty(
    hasSimOut ? simResponse!.outAmountUi : null,
    amountUsd,
    outputPriceUsd,
    resolvedOutSym,
  );

  return {
    prefix,
    chips: [
      { text: formatSignedAsset("-", inQty, amountUsd, inSym), tone: "out" },
      { text: formatSignedAsset("+", outQty, amountUsd, resolvedOutSym), tone: "in" },
    ],
    isSimulated,
  };
}
