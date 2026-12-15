import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import type { GenUiExecutionStepSpec } from "@/lib/genui-engine";
import { canonicalOnChainAsset, sameOnChainAsset } from "./assets";
import { mapDexProtocol, mapLendingProtocol, resolveKnownMint } from "./formula-helpers";
import type { LegCompileContext, LendingProtocolId, StepIOContract } from "./types";

export function splitLpPairAssets(lpSymbol: string): { base: string; quote: string } {
  const slashIdx = lpSymbol.indexOf("/");
  if (slashIdx > 0 && slashIdx < lpSymbol.length - 1) {
    return {
      base: canonicalOnChainAsset(lpSymbol.slice(0, slashIdx)),
      quote: canonicalOnChainAsset(lpSymbol.slice(slashIdx + 1)),
    };
  }
  return { base: canonicalOnChainAsset(lpSymbol), quote: "USDC" };
}

export function buildLendingWithdrawStep(params: {
  id: string;
  resolveMint?: LegCompileContext["resolveMint"];
  protocol: LendingProtocolId;
  asset: string;
  fromId: string;
  amtFormula: string;
  condFormula?: string;
  isVi: boolean;
  legId?: string;
}): { step: GenUiExecutionStepSpec; contract: StepIOContract } {
  const { id, protocol, asset, fromId, amtFormula, condFormula, isVi, legId } = params;
  const proto = mapLendingProtocol(protocol);
  const mint = (params.resolveMint ?? resolveKnownMint)(asset);
  return {
    step: {
      id,
      protocol: proto.execProtocol,
      action: "withdraw",
      title: isVi ? `Rút ${asset} từ ${proto.label}` : `Withdraw ${asset} from ${proto.label}`,
      subtitle: isVi
        ? `Rút ${asset} đang gửi về ví khả dụng cho bước tiếp theo`
        : `Release supplied ${asset} to wallet for downstream execution`,
      inputSymbol: asset,
      outputSymbol: asset,
      amountFormula: amtFormula,
      ...(condFormula ? { conditionFormula: condFormula } : {}),
      fundingSource: "prior-step",
      dependsOnStepId: fromId,
      dependsOnStepIds: [fromId],
      ...(mint ? { inputMint: mint, outputMint: mint } : {}),
      deepLinkUrl: proto.deepLinkUrl,
    },
    contract: {
      requiredAsset: asset,
      requiredCustody: "protocol-supply",
      producedAsset: asset,
      producedCustody: "wallet",
      legId,
      budgetFormula: amtFormula,
    },
  };
}

export function buildLpWithdrawStep(params: {
  id: string;
  resolveMint?: LegCompileContext["resolveMint"];
  dex: "orca" | "raydium" | "meteora";
  lpSymbol: string;
  reqAsset: string;
  fromId: string;
  amtFormula: string;
  condFormula?: string;
  isVi: boolean;
  legId?: string;
}): { step: GenUiExecutionStepSpec; contract: StepIOContract; releasedAsset: string } {
  const { id, dex, lpSymbol, reqAsset, fromId, amtFormula, condFormula, isVi, legId } = params;
  const dexMeta = mapDexProtocol(dex);
  const pair = splitLpPairAssets(lpSymbol);
  const releasedAsset = sameOnChainAsset(reqAsset, pair.quote)
    ? pair.quote
    : sameOnChainAsset(reqAsset, pair.base)
      ? pair.base
      : pair.base;
  const resolveMint = params.resolveMint ?? resolveKnownMint;
  const baseMint = resolveMint(pair.base);
  const quoteMint = resolveMint(pair.quote);
  const outMint = resolveMint(releasedAsset);

  return {
    releasedAsset,
    step: {
      id,
      protocol: dexMeta.execProtocol,
      action: "withdraw",
      title: isVi
        ? `Rút LP ${pair.base}/${pair.quote} (${dexMeta.label})`
        : `Remove ${pair.base}/${pair.quote} LP (${dexMeta.label})`,
      subtitle: isVi
        ? `Đóng vị thế LP giải phóng ${pair.base} + ${pair.quote} về ví khả dụng`
        : `Withdraw LP liquidity back to wallet as ${pair.base} + ${pair.quote}`,
      inputSymbol: pair.base,
      secondaryInputSymbol: pair.quote,
      outputSymbol: releasedAsset,
      amountFormula: amtFormula,
      ...(condFormula ? { conditionFormula: condFormula } : {}),
      fundingSource: "prior-step",
      dependsOnStepId: fromId,
      dependsOnStepIds: [fromId],
      ...(baseMint ? { inputMint: baseMint } : {}),
      ...(quoteMint ? { secondaryInputMint: quoteMint } : {}),
      ...(outMint ? { outputMint: outMint } : {}),
      deepLinkUrl: dexMeta.deepLinkUrl,
    },
    contract: {
      requiredAsset: lpSymbol,
      requiredCustody: "lp",
      producedAsset: releasedAsset,
      producedCustody: "wallet",
      legId,
      budgetFormula: amtFormula,
    },
  };
}

export function buildJupiterSwapStep(params: {
  id: string;
  resolveMint?: LegCompileContext["resolveMint"];
  fromAsset: string;
  toAsset: string;
  cursorId: string;
  amtFormula: string;
  tokenAmountFormula?: string;
  tokenAmountUnit?: string;
  condFormula?: string;
  fundingSource: "wallet" | "prior-step" | "borrowed";
  isVi: boolean;
  legId?: string;
}): { step: GenUiExecutionStepSpec; contract: StepIOContract } {
  const { id, fromAsset, toAsset, cursorId, amtFormula, tokenAmountFormula, tokenAmountUnit, condFormula, fundingSource, isVi, legId } = params;
  const resolveMint = params.resolveMint ?? resolveKnownMint;
  const inMint = resolveMint(fromAsset);
  const outMint = resolveMint(toAsset);
  return {
    step: {
      id,
      protocol: "jupiter",
      action: "swap",
      title: isVi ? `Đổi ${fromAsset} → ${toAsset} qua Jupiter` : `Swap ${fromAsset} → ${toAsset} via Jupiter`,
      subtitle: isVi
        ? `Quy đổi ${fromAsset} sang ${toAsset} để khớp tài sản đầu vào`
        : `Convert ${fromAsset} into ${toAsset} to match downstream input`,
      inputSymbol: fromAsset,
      outputSymbol: toAsset,
      amountFormula: amtFormula,
      ...(tokenAmountFormula ? { tokenAmountFormula } : {}),
      ...(tokenAmountUnit ? { tokenAmountUnit } : {}),
      ...(condFormula ? { conditionFormula: condFormula } : {}),
      fundingSource,
      ...(cursorId !== WALLET_ROOT_NODE_ID ? { dependsOnStepId: cursorId, dependsOnStepIds: [cursorId] } : {}),
      ...(inMint ? { inputMint: inMint } : {}),
      ...(outMint ? { outputMint: outMint } : {}),
      deepLinkUrl: "https://jup.ag/",
    },
    contract: {
      requiredAsset: fromAsset,
      requiredCustody: "wallet",
      producedAsset: toAsset,
      producedCustody: "wallet",
      legId,
      budgetFormula: amtFormula,
    },
  };
}
