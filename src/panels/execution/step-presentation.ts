import {
  computeLpPairingBreakdown,
  formatStepAmountDisplay,
  isExternalManualExecutionStep,
  isKaminoBorrowAction,
  type ExecutionStepSpec,
  type StepEdgeKind,
} from "@/lib/execution-flow";
import { cleanLpBaseSymbol } from "@/lib/execution-step-metrics";
import type { ProtocolSimulateResponse } from "@/lib/protocol-simulate";
import type { DemoReceipt } from "@/lib/demo/receipt";

export type StepRunStatus =
  | "idle"
  | "running"
  | "ok"
  | "warn"
  | "submitted"
  | "executed"
  | "blocked"
  | "error";

/**
 * Formats a concise, informative summary for the `handleSimulateAll` toast
 * that surfaces exact step numbers, titles, and short reasons for every warned
 * or failed step without ever dropping `errCount` or `warnCount`.
 */
export function buildSimulateAllToastDescription(params: {
  totalSteps: number;
  okCount: number;
  warnCount: number;
  errCount: number;
  warnedDetails: ReadonlyArray<string>;
  errorDetails: ReadonlyArray<string>;
  latestSlot: number | null;
  totalCu: number;
  isVi: boolean;
}): string {
  const {
    totalSteps,
    okCount,
    warnCount,
    errCount,
    warnedDetails,
    errorDetails,
    latestSlot,
    totalCu,
    isVi,
  } = params;
  const passWord = isVi ? "đạt" : "PASS";
  const parts: string[] = [];

  if (errorDetails.length > 0) {
    parts.push(...errorDetails.slice(0, 2));
    if (errorDetails.length > 2) {
      parts.push(
        isVi
          ? `+${errorDetails.length - 2} lỗi khác`
          : `+${errorDetails.length - 2} more errors`
      );
    }
  }
  if (warnedDetails.length > 0) {
    parts.push(...warnedDetails.slice(0, 2));
    if (warnedDetails.length > 2) {
      parts.push(
        isVi
          ? `+${warnedDetails.length - 2} lưu ý khác`
          : `+${warnedDetails.length - 2} more notices`
      );
    }
  }
  if (errCount > 0) {
    parts.push(
      isVi ? `${errCount} lỗi` : `${errCount} error${errCount > 1 ? "s" : ""}`
    );
  }
  if (warnCount > 0) {
    parts.push(
      isVi
        ? `${warnCount} lưu ý`
        : `${warnCount} notice${warnCount > 1 ? "s" : ""}`
    );
  }
  parts.push(`${okCount}/${totalSteps} ${passWord}`);
  if (latestSlot !== null) {
    parts.push(`Slot #${latestSlot.toLocaleString("en-US")}`);
  }
  if (totalCu > 0) {
    parts.push(`${totalCu.toLocaleString("en-US")} CU`);
  }
  return parts.join(" · ");
}

export function formatRangeCompact(live: {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
}): string | null {
  if (
    live.lowerRangePct !== undefined &&
    live.upperRangePct !== undefined &&
    Math.abs(live.lowerRangePct - live.upperRangePct) > 0.05
  ) {
    return `-${live.lowerRangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%/+${live.upperRangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  if (live.rangePct !== undefined) {
    return `±${live.rangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  return null;
}

export function buildEdgeHandoffLabel(params: {
  edgeKind: StepEdgeKind;
  currStep: ExecutionStepSpec;
  currLive: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    rangePct?: number;
    lowerRangePct?: number;
    upperRangePct?: number;
  };
  currState: {
    status: StepRunStatus;
    response?: Pick<ProtocolSimulateResponse, "outAmountUi" | "outSymbol">;
  };
  nextStep: ExecutionStepSpec;
  nextLive: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    rangePct?: number;
    lowerRangePct?: number;
    upperRangePct?: number;
    lpBaseUsedUsd?: number;
    lpQuoteUsedUsd?: number;
    residualBaseUsd?: number;
    residualQuoteUsd?: number;
  };
  nextState?: {
    demoReceipt?: Pick<DemoReceipt, "model">;
    response?: Pick<ProtocolSimulateResponse, "lpDepositSplit">;
  };
  availableBorrowedForLpUsd?: number;
  nextDisplayNum: number;
  isVi: boolean;
}): string {
  const {
    edgeKind,
    currStep,
    currLive,
    currState,
    nextStep,
    nextLive,
    nextState,
    availableBorrowedForLpUsd,
    nextDisplayNum,
    isVi,
  } = params;

  if (nextState?.demoReceipt?.model === "lp-inventory") {
    return isVi ? "Đã ghi sổ cặp LP" : "LP inventory booked";
  }

  // Parallel independent branch: NEVER fabricate a fake token handoff arrow!
  if (edgeKind === "parallel-branch") {
    if (nextStep.fundingSource === "borrowed") {
      return isVi
        ? "Nhánh độc lập · Từ vốn vay USDC"
        : "Parallel · From borrowed USDC";
    }
    if (isExternalManualExecutionStep(nextStep)) {
      return isVi
        ? `Nhánh ngoài app · Thực thi trên ${nextStep.deepLinkLabel || "dApp"}`
        : `External dApp · Execute on ${nextStep.deepLinkLabel || "dApp"}`;
    }
    if (nextStep.protocol === "reserve" || nextStep.actionKind === "hold") {
      return isVi
        ? "Nhánh độc lập · Giữ lại trong ví USDC"
        : "Parallel · Kept in wallet USDC";
    }
    return isVi
      ? "Nhánh độc lập · Từ ví USDC"
      : "Parallel · From wallet USDC";
  }

  // Conditional exit / take-profit leg following an acquisition leg on the same asset
  if (edgeKind === "conditional-exit") {
    const assetSym = cleanLpBaseSymbol(
      nextStep.inputSymbol || currStep.outputSymbol,
      currStep.outputSymbol
    );
    if (nextStep.actionKind === "sell") {
      return isVi
        ? `Chờ chốt lời · Dùng số dư ${assetSym}`
        : `Exit leg · Uses ${assetSym} balance`;
    }
    return isVi
      ? `Nhánh thoát · Dùng vị thế ${assetSym}`
      : `Exit leg · Uses ${assetSym} position`;
  }

  const currDisplay = formatStepAmountDisplay(currStep, currLive);
  const nextDisplay = formatStepAmountDisplay(nextStep, nextLive);
  const currUsdStr = `$${currDisplay.usdRoundedStr}`;
  const currQty = currDisplay.tokenQty;
  const currUnit = currDisplay.tokenUnit;
  const simOut = currState.response?.outAmountUi;
  const simOutSym = cleanLpBaseSymbol(
    currState.response?.outSymbol ?? currStep.outputSymbol,
    currStep.outputSymbol
  );

  // Edge 1: Safety Audit Gate -> Next Step
  if (edgeKind === "safety-gate" || currStep.protocol === "solana-audit") {
    const passed =
      currState.status === "executed" || currState.status === "ok";
    if (nextDisplay.isTokenNative && nextDisplay.tokenQty && nextDisplay.tokenUnit) {
      const qtyStr = nextDisplay.ctaAmountText;
      return passed
        ? isVi
          ? `Sẵn sàng · ${qtyStr}`
          : `Ready · ${qtyStr}`
        : isVi
          ? `Kiểm tra → ${qtyStr}`
          : `Check → ${qtyStr}`;
    }
    return passed
      ? isVi
        ? "Sẵn sàng"
        : "Ready"
      : isVi
        ? `Kiểm tra → Bước ${nextDisplayNum}`
        : `Check → Step ${nextDisplayNum}`;
  }

  // Edge 2: Jito Stake -> Kamino Collateral/Borrow
  if (currStep.protocol === "jito" && isKaminoBorrowAction(nextStep)) {
    if (typeof simOut === "number" && simOut > 0) {
      const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return isVi
        ? `~${outStr} ${simOutSym} (~${currUsdStr}) → Thế chấp Kamino`
        : `~${outStr} ${simOutSym} (~${currUsdStr}) → Kamino Collateral`;
    }
    const fromSuffix =
      currQty && currQty > 0 && currUnit
        ? isVi
          ? ` (từ ${currQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${currUnit})`
          : ` (from ${currQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${currUnit})`
        : "";
    return isVi
      ? `~${currUsdStr} ${currStep.outputSymbol}${fromSuffix} → Thế chấp Kamino`
      : `~${currUsdStr} ${currStep.outputSymbol}${fromSuffix} → Kamino Collateral`;
  }

  // Edge 2b: Jito Stake -> CLMM LP (sequential LST + USDC LP chain)
  if (
    currStep.protocol === "jito" &&
    currStep.actionKind !== "unstake" &&
    nextStep.actionKind === "lp-deposit"
  ) {
    const rangeTag = formatRangeCompact(nextLive);
    const rangePart = rangeTag ? ` ${rangeTag}` : "";
    const quoteSym =
      nextStep.secondaryInputSymbol ||
      (nextStep.outputSymbol.includes("/")
        ? nextStep.outputSymbol.split("/")[1]?.trim() || "USDC"
        : "USDC");
    const lstSym = simOutSym || currStep.outputSymbol || "jitoSOL";
    if (typeof simOut === "number" && simOut > 0) {
      const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return isVi
        ? `~${outStr} ${lstSym} + ${quoteSym} → LP ${lstSym}/${quoteSym}${rangePart}`
        : `~${outStr} ${lstSym} + ${quoteSym} → ${lstSym}/${quoteSym} LP${rangePart}`;
    }
    return isVi
      ? `~${currUsdStr} ${lstSym} + ${quoteSym} → LP ${lstSym}/${quoteSym}${rangePart}`
      : `~${currUsdStr} ${lstSym} + ${quoteSym} → ${lstSym}/${quoteSym} LP${rangePart}`;
  }

  // Edge 3: Kamino Borrow -> Jupiter Swap
  if (isKaminoBorrowAction(currStep) && nextStep.protocol === "jupiter") {
    const swapPct =
      currLive.amountUsd > 0
        ? Math.min(100, Math.max(1, Math.round((nextLive.amountUsd / currLive.amountUsd) * 100)))
        : 50;
    const keepPct = Math.max(0, 100 - swapPct);
    const outSym =
      currStep.outputSymbol.toUpperCase() === currStep.inputSymbol.toUpperCase()
        ? "USDC"
        : currStep.outputSymbol;
    if (nextStep.feedsLpStepId) {
      return isVi
        ? `${currUsdStr} ${outSym} vay → ${swapPct}% Đổi ${nextStep.outputSymbol} · ${keepPct}% giữ cho LP`
        : `${currUsdStr} Borrowed ${outSym} → ${swapPct}% Swap ${nextStep.outputSymbol} · ${keepPct}% kept for LP`;
    }
    return isVi
      ? `${currUsdStr} ${outSym} vay → Phân bổ $${Math.round(nextLive.amountUsd).toLocaleString("en-US")} sang ${nextStep.outputSymbol}`
      : `${currUsdStr} Borrowed ${outSym} → Route $${Math.round(nextLive.amountUsd).toLocaleString("en-US")} into ${nextStep.outputSymbol}`;
  }

  // Edge 4: Jupiter Swap -> CLMM LP (Orca / Raydium / Meteora)
  if (
    currStep.protocol === "jupiter" &&
    (nextStep.protocol === "orca" ||
      nextStep.protocol === "raydium" ||
      nextStep.protocol === "meteora")
  ) {
    const rangeTag = formatRangeCompact(nextLive);
    const rangePart = rangeTag ? ` ${rangeTag}` : "";
    const lpBaseSym = cleanLpBaseSymbol(currStep.outputSymbol, "SOL");
    const lpQuoteSym =
      nextStep.secondaryInputSymbol ||
      (nextStep.outputSymbol.includes("/")
        ? nextStep.outputSymbol.split("/")[1]?.trim() || "USDC"
        : "USDC");
    const pairing = computeLpPairingBreakdown({
      lpPrincipalUsd: nextLive.amountUsd,
      swappedBaseUsd: currLive.amountUsd,
      totalBudgetUsd:
        nextStep.fundingSource === "borrowed"
          ? availableBorrowedForLpUsd
          : undefined,
      baseSymbol: lpBaseSym,
      quoteSymbol: lpQuoteSym,
      rangePct: nextLive.rangePct,
      lowerRangePct: nextLive.lowerRangePct,
      upperRangePct: nextLive.upperRangePct,
      explicitBaseUsedUsd: nextLive.lpBaseUsedUsd,
      explicitQuoteUsedUsd: nextLive.lpQuoteUsedUsd,
      explicitResidualBaseUsd: nextLive.residualBaseUsd,
      explicitResidualQuoteUsd: nextLive.residualQuoteUsd,
    });
    const residualSuffix =
      pairing.idleUsd > 0 && pairing.idleSymbol
        ? isVi
          ? ` · dư ~$${pairing.idleUsd.toLocaleString("en-US")} ${pairing.idleSymbol}`
          : ` · ~$${pairing.idleUsd.toLocaleString("en-US")} ${pairing.idleSymbol} idle`
        : "";
    const lpSplit = nextState?.response?.lpDepositSplit;
    if (lpSplit) {
      const baseStr = lpSplit.baseTokenAmount.toLocaleString("en-US", {
        maximumFractionDigits: 3,
      });
      const baseSym = cleanLpBaseSymbol(lpSplit.baseSymbol, lpBaseSym);
      const quoteUsdRounded = Math.round(lpSplit.quoteUsdAmount).toLocaleString("en-US");
      return `~${baseStr} ${baseSym} + ~$${quoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
    }
    const usedBaseUsdRounded = Math.round(pairing.usedBaseUsd).toLocaleString("en-US");
    const usedQuoteUsdRounded = Math.round(pairing.usedQuoteUsd).toLocaleString("en-US");
    if (typeof simOut === "number" && simOut > 0) {
      const usedBaseFraction =
        currLive.amountUsd > 0
          ? Math.min(1, pairing.usedBaseUsd / currLive.amountUsd)
          : 1;
      const lpBaseQty = simOut * usedBaseFraction;
      const outStr = lpBaseQty.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return `~${outStr} ${simOutSym} + ~$${usedQuoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
    }
    return `$${usedBaseUsdRounded} ${lpBaseSym} + $${usedQuoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
  }

  // Generic data handoff
  if (typeof simOut === "number" && simOut > 0) {
    const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
    return isVi
      ? `~${outStr} ${simOutSym} → Bước ${nextDisplayNum}`
      : `~${outStr} ${simOutSym} → Step ${nextDisplayNum}`;
  }
  const handoffAmtText = currDisplay.isTokenNative
    ? currDisplay.ctaAmountText
    : `${currUsdStr} ${currStep.outputSymbol}`;
  return isVi
    ? `${handoffAmtText} → Bước ${nextDisplayNum}`
    : `${handoffAmtText} → Step ${nextDisplayNum}`;
}
