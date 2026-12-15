import { z } from "zod";
import {
  isPublicDryRunBalanceShortageError,
  isPublicDryRunQuoteVerified,
  PUBLIC_DRY_RUN_SIGNER,
} from "@/lib/jupiter-simulate";
import {
  KNOWN_MINT_DECIMALS,
  SOL_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-assets";
import type { PreTradeVerdictSummary } from "@/lib/pretrade-risk";
import { exactAmountUi, uiAmountToRawString } from "@/lib/swap-utils";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

export const EXECUTION_PROTOCOLS = [
  "solana-audit",
  "jupiter",
  "orca",
  "raydium",
  "meteora",
  "kamino",
  "jito",
  "reserve",
] as const;

export type ExecutionProtocol = (typeof EXECUTION_PROTOCOLS)[number];

export const JITOSOL_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";

export const PROTOCOL_PROGRAM_IDS: Record<
  Exclude<ExecutionProtocol, "solana-audit" | "reserve">,
  { programId: string; label: string; appUrl: string }
> = {
  jupiter: {
    programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    label: "Jupiter v6",
    appUrl: "https://jup.ag",
  },
  orca: {
    programId: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
    label: "Orca Whirlpool",
    appUrl: "https://www.orca.so/pools",
  },
  raydium: {
    programId: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
    label: "Raydium CLMM",
    appUrl: "https://raydium.io/liquidity-pools/",
  },
  meteora: {
    programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
    label: "Meteora DLMM",
    appUrl: "https://app.meteora.ag",
  },
  kamino: {
    programId: "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD",
    label: "Kamino Lend",
    appUrl: "https://app.kamino.finance",
  },
  jito: {
    programId: "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy",
    label: "Jito Stake Pool",
    appUrl: "https://www.jito.network/staking/",
  },
};

export const PROTOCOL_LABELS: Readonly<Record<ExecutionProtocol, string>> = {
  "solana-audit": "Solana RPC Audit",
  jupiter: PROTOCOL_PROGRAM_IDS.jupiter.label,
  orca: PROTOCOL_PROGRAM_IDS.orca.label,
  raydium: PROTOCOL_PROGRAM_IDS.raydium.label,
  meteora: PROTOCOL_PROGRAM_IDS.meteora.label,
  kamino: PROTOCOL_PROGRAM_IDS.kamino.label,
  jito: PROTOCOL_PROGRAM_IDS.jito.label,
  reserve: "USDC Reserve",
};

export const KNOWN_PROTOCOL_OWNER_LABELS: Readonly<Record<string, string>> = {
  [PROTOCOL_PROGRAM_IDS.jupiter.programId]: "Jupiter v6",
  [PROTOCOL_PROGRAM_IDS.orca.programId]: "Orca Whirlpool",
  [PROTOCOL_PROGRAM_IDS.raydium.programId]: "Raydium CLMM",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM v4",
  [PROTOCOL_PROGRAM_IDS.meteora.programId]: "Meteora DLMM",
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: "Meteora DAMM v2",
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: "Meteora Pools",
  [PROTOCOL_PROGRAM_IDS.kamino.programId]: "Kamino Lend",
  [PROTOCOL_PROGRAM_IDS.jito.programId]: "Jito Stake Pool",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap AMM",
  [TOKEN_PROGRAM_ID]: "SPL Token",
  [TOKEN_2022_PROGRAM_ID]: "Token-2022",
  BPFLoaderUpgradeab1e11111111111111111111111: "BPF Upgradeable Loader",
  BPFLoader2111111111111111111111111111111111: "BPF Loader v2",
};

const OptionalSolanaPubkeySchema = (fieldName: string) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .transform((value) => {
      if (typeof value !== "string") return undefined;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    })
    .refine(
      (value) => value === undefined || isValidSolanaPubkey(value),
      `Invalid ${fieldName}`
    );

export const ProtocolSimulateRequestSchema = z.object({
  protocol: z.enum(EXECUTION_PROTOCOLS),
  inputMint: OptionalSolanaPubkeySchema("inputMint"),
  outputMint: OptionalSolanaPubkeySchema("outputMint"),
  outputSymbol: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((value) => {
      if (typeof value !== "string") return undefined;
      const trimmed = value.trim().slice(0, 32);
      return trimmed.length > 0 ? trimmed : undefined;
    }),
  poolAddress: OptionalSolanaPubkeySchema("poolAddress"),
  amountUsd: z.coerce
    .number()
    .finite()
    .min(1, "amountUsd must be at least 1")
    .max(10_000_000, "amountUsd must not exceed 10,000,000")
    .optional()
    .default(1_000),
  rangePct: z.coerce
    .number()
    .finite()
    .min(1, "rangePct must be at least 1")
    .max(95, "rangePct must not exceed 95")
    .optional(),
  lowerRangePct: z.coerce
    .number()
    .finite()
    .min(1, "lowerRangePct must be at least 1")
    .max(95, "lowerRangePct must not exceed 95")
    .optional(),
  upperRangePct: z.coerce
    .number()
    .finite()
    .min(1, "upperRangePct must be at least 1")
    .max(200, "upperRangePct must not exceed 200")
    .optional(),
  slippageBps: z.coerce
    .number()
    .int()
    .min(1)
    .max(5_000)
    .optional()
    .default(50),
  userPublicKey: OptionalSolanaPubkeySchema("userPublicKey"),
});

export type ProtocolSimulateRequest = z.infer<
  typeof ProtocolSimulateRequestSchema
>;

export interface LpDepositSplitPreview {
  lowerPriceUsd: number;
  upperPriceUsd: number;
  baseTokenAmount: number;
  baseSymbol: string;
  quoteUsdAmount: number;
  poolVerifiedOnChain: boolean;
  poolOwnerProgram: string | null;
}

export interface VerifiedProtocolAccount {
  address: string;
  label: string;
  executable: boolean;
  owner: string | null;
}

export interface ProtocolSimulateResponse {
  ok: boolean;
  protocol: ExecutionProtocol;
  protocolLabel: string;
  slot: number | null;
  unitsConsumed: number | null;
  priceImpactPct: number | null;
  inputMint?: string;
  outputMint?: string;
  inputDecimals?: number;
  outputDecimals?: number;
  signerBalanceLimited?: boolean;
  dryRunResized?: boolean;
  inAmountUi?: number | null;
  outAmountUi: number | null;
  outSymbol: string | null;
  routeLabels: string[];
  programsInvoked: string[];
  programIdsInvoked?: string[];
  verifiedAccounts?: VerifiedProtocolAccount[];
  verificationScope?:
    | "bpf-tx-simulation"
    | "account-verify-plus-swap-sim"
    | "account-verify-only"
    | "onchain-audit";
  logs: string[];
  verifiedProgramId: string | null;
  verifiedProgramName: string | null;
  summaryVi: string;
  summaryEn: string;
  warningVi: string | null;
  warningEn: string | null;
  deepLinkUrl: string;
  deepLinkLabel: string;
  solscanUrl: string;
  latencyMs: number;
  simulationMode: "connected-wallet" | "public-dry-run" | "rpc-verify";
  simulatedSigner: string;
  rpcEndpointLabel: string;
  auditVerdict?: PreTradeVerdictSummary | null;
  lpDepositSplit?: LpDepositSplitPreview | null;
}

/** Settle only a complete, full-size swap matching the original strategy step. */
export function verifiedDemoSwap(
  sim: ProtocolSimulateResponse,
  order: { inputMint: string; outputMint: string; sell: boolean; amountUsd: number; tokenQty?: number },
) {
  const { inputMint, outputMint, sell, amountUsd, tokenQty } = order;
  const isTokenToToken = inputMint !== USDC_MINT && outputMint !== USDC_MINT;
  if (sim.ok !== true || sim.protocol !== "jupiter" ||
      sim.simulationMode !== "public-dry-run" || sim.simulatedSigner !== PUBLIC_DRY_RUN_SIGNER ||
      sim.verificationScope !== "bpf-tx-simulation" || !Number.isSafeInteger(sim.slot) || Number(sim.slot) <= 0 ||
      !sim.programIdsInvoked?.includes(PROTOCOL_PROGRAM_IDS.jupiter.programId) ||
      inputMint === outputMint || sim.inputMint !== inputMint || sim.outputMint !== outputMint ||
      (!isTokenToToken && (sell ? outputMint : inputMint) !== USDC_MINT)) return null;

  const { inAmountUi, outAmountUi, inputDecimals, outputDecimals } = sim;
  if (typeof inAmountUi !== "number" || typeof outAmountUi !== "number" ||
      inputDecimals === undefined || outputDecimals === undefined ||
      (KNOWN_MINT_DECIMALS[inputMint] ?? inputDecimals) !== inputDecimals ||
      (KNOWN_MINT_DECIMALS[outputMint] ?? outputDecimals) !== outputDecimals ||
      exactAmountUi(uiAmountToRawString(inAmountUi, inputDecimals), inputDecimals) !== inAmountUi ||
      exactAmountUi(uiAmountToRawString(outAmountUi, outputDecimals), outputDecimals) !== outAmountUi ||
      (isTokenToToken
        ? !(tokenQty !== undefined && tokenQty > 0 && inAmountUi === tokenQty && outAmountUi > 0)
        : (!sell && inAmountUi !== (tokenQty ?? amountUsd))) ||
      (tokenQty !== undefined && (tokenQty <= 0 || inAmountUi !== tokenQty))) return null;
  return { inAmountUi, outAmountUi, inputDecimals, outputDecimals };
}

/**
 * Computes exact Uniswap V3 / Orca Whirlpool concentrated liquidity deposit split
 * (x0 base tokens + y0 quote USD) at entry spot price p0 for range [p0*(1-r), p0*(1+r)],
 * preserving exact value conservation `baseTokenAmount * spotPrice + quoteUsdAmount === capitalUsd`.
 */
export function computeClmmDepositPreview(
  capitalUsd: number,
  spotPrice: number,
  rangePct: number,
  baseSymbol: string,
  options?: {
    baseDecimals?: number;
    lowerRangePct?: number;
    upperRangePct?: number;
    poolVerifiedOnChain?: boolean;
    poolOwnerProgram?: string | null;
  }
): LpDepositSplitPreview {
  const safeCapital =
    Number.isFinite(capitalUsd) && capitalUsd > 0 ? capitalUsd : 0;
  const safeSpot = Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : 1;
  const clampedRangePct = Number.isFinite(rangePct)
    ? Math.min(95, Math.max(1, rangePct))
    : 15;
  const lowerPct =
    typeof options?.lowerRangePct === "number" && Number.isFinite(options.lowerRangePct)
      ? Math.min(95, Math.max(1, Math.abs(options.lowerRangePct)))
      : clampedRangePct;
  const upperPct =
    typeof options?.upperRangePct === "number" && Number.isFinite(options.upperRangePct)
      ? Math.min(200, Math.max(1, Math.abs(options.upperRangePct)))
      : clampedRangePct;

  const pa = safeSpot * (1 - lowerPct / 100);
  const pb = safeSpot * (1 + upperPct / 100);
  const sqrtP0 = Math.sqrt(safeSpot);
  const sqrtPa = Math.sqrt(pa);
  const sqrtPb = Math.sqrt(pb);

  const unitBase = 1 / sqrtP0 - 1 / sqrtPb;
  const unitQuote = sqrtP0 - sqrtPa;
  const unitTotalValue = unitBase * safeSpot + unitQuote;

  const liquidity =
    unitTotalValue > 0 && Number.isFinite(unitTotalValue)
      ? safeCapital / unitTotalValue
      : 0;
  const rawBaseAmount = liquidity * unitBase;
  const maxBaseDec = safeSpot >= 1 ? 6 : 4;
  const baseDec = Number.isInteger(options?.baseDecimals)
    ? Math.min(Math.max(0, options!.baseDecimals!), maxBaseDec)
    : maxBaseDec;
  const baseTokenAmount =
    Number.isFinite(rawBaseAmount) && rawBaseAmount > 0
      ? Number(rawBaseAmount.toFixed(baseDec))
      : 0;
  const quoteUsdAmount =
    safeCapital > 0
      ? Number(Math.max(0, safeCapital - baseTokenAmount * safeSpot).toFixed(4))
      : 0;

  const priceDecimals = safeSpot >= 100 ? 2 : safeSpot >= 1 ? 4 : 8;
  const cleanBaseSymbol =
    baseSymbol
      .trim()
      .replace(/\s+(?:LP|DLMM|CLMM)$/i, "")
      .split("/")[0]
      ?.trim() || "TOKEN";

  return {
    lowerPriceUsd: Number(pa.toFixed(priceDecimals)),
    upperPriceUsd: Number(pb.toFixed(priceDecimals)),
    baseTokenAmount,
    baseSymbol: cleanBaseSymbol,
    quoteUsdAmount,
    poolVerifiedOnChain: Boolean(options?.poolVerifiedOnChain),
    poolOwnerProgram: options?.poolOwnerProgram ?? null,
  };
}

/**
 * Formats a CLMM / DLMM pool pair label without duplicating `/${quoteSymbol}`
 * when `poolSymbol` already includes a slash (e.g. `"SOL/USDC"` -> `"SOL/USDC LP"`,
 * NEVER `"SOL/USDC/USDC LP"`).
 */
export function formatClmmPoolSymbol(
  poolSymbol: string,
  quoteSymbol = "USDC",
  suffix?: string
): string {
  const cleaned = poolSymbol
    .trim()
    .replace(/\s+(?:LP|DLMM|CLMM)$/i, "")
    .trim();
  const base = cleaned || "SOL";
  const pair = base.includes("/") ? base : `${base}/${quoteSymbol.trim() || "USDC"}`;
  return suffix ? `${pair} ${suffix}` : pair;
}

/**
 * Builds an exact external protocol deep link for user verification or manual execution.
 */
export function buildProtocolDeepLink(
  protocol: ExecutionProtocol,
  params?: {
    inputMint?: string | null;
    outputMint?: string | null;
    poolAddress?: string | null;
    outputSymbol?: string | null;
  }
): { url: string; label: string } {
  const inputMint = params?.inputMint?.trim() || USDC_MINT;
  const outputMint =
    params?.outputMint?.trim() ||
    (protocol === "jito" ? JITOSOL_MINT : SOL_MINT);
  const poolAddress = params?.poolAddress?.trim() || "";

  switch (protocol) {
    case "solana-audit":
      return {
        url: `https://solscan.io/token/${encodeURIComponent(outputMint)}`,
        label: "Solscan",
      };
    case "jupiter":
      return {
        url: `https://jup.ag/swap/${encodeURIComponent(inputMint)}-${encodeURIComponent(outputMint)}`,
        label: "Jupiter",
      };
    case "orca":
      return {
        url: `https://www.orca.so/pools?tokens=${encodeURIComponent(outputMint)}`,
        label: "Orca",
      };
    case "raydium":
      return {
        url: `https://raydium.io/liquidity-pools/?token=${encodeURIComponent(outputMint)}`,
        label: "Raydium",
      };
    case "meteora":
      return {
        url: poolAddress
          ? `https://app.meteora.ag/dlmm/${encodeURIComponent(poolAddress)}`
          : PROTOCOL_PROGRAM_IDS.meteora.appUrl,
        label: "Meteora",
      };
    case "kamino":
      return {
        url: PROTOCOL_PROGRAM_IDS.kamino.appUrl,
        label: "Kamino",
      };
    case "jito":
      return {
        url: PROTOCOL_PROGRAM_IDS.jito.appUrl,
        label: "Jito",
      };
    case "reserve":
      return {
        url: `https://solscan.io/token/${encodeURIComponent(USDC_MINT)}`,
        label: "USDC",
      };
  }
}

export function resolveEffectiveMints(
  req: Pick<ProtocolSimulateRequest, "protocol" | "inputMint" | "outputMint">
): { inputMint: string; outputMint: string } {
  const inputMint = req.inputMint ?? USDC_MINT;
  const outputMint =
    req.outputMint ??
    (req.protocol === "jito"
      ? JITOSOL_MINT
      : req.protocol === "reserve"
        ? USDC_MINT
        : SOL_MINT);
  return { inputMint, outputMint };
}

/**
 * Returns true when a public unfunded dry-run signer failed on-chain balance /
 * ATA checks (e.g. Jupiter Custom 6024 / 0x1788) DESPITE returning
 * a valid live Mainnet quote (`outAmountUi > 0`). Genuine slippage failures
 * (Custom 6001 / 0x1771 / SlippageToleranceExceeded) are NEVER softened.
 * Delegates to the Single Source of Truth helper in `src/lib/jupiter-simulate.ts`.
 */
export function isExpectedPublicDryRunQuoteVerified(params: {
  simulationMode: "connected-wallet" | "public-dry-run" | "rpc-verify";
  ok: boolean;
  outAmountUi: number | null;
  errSummary: string | null;
  logs?: ReadonlyArray<string> | null;
  targetProgramInvoked?: boolean;
}): boolean {
  const hasValidQuote =
    params.outAmountUi !== null &&
    Number.isFinite(params.outAmountUi) &&
    params.outAmountUi > 0;
  if (!hasValidQuote || params.ok || params.simulationMode !== "public-dry-run") {
    return false;
  }
  if (params.targetProgramInvoked === false) return false;
  if (!params.errSummary && (!params.logs || params.logs.length === 0)) {
    return true;
  }
  return isPublicDryRunQuoteVerified({
    simulationMode: params.simulationMode,
    ok: params.ok,
    hasValidQuote,
    targetProgramInvoked: params.targetProgramInvoked,
    logs: params.logs,
    errSummary: params.errSummary,
  });
}

export { isPublicDryRunBalanceShortageError, isPublicDryRunQuoteVerified };
