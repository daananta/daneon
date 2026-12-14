import { z } from "zod";
import {
  PROTOCOL_PROGRAM_IDS,
  type LpDepositSplitPreview,
} from "@/lib/protocol-simulate";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

export const TX_BUILDABLE_PROTOCOLS = [
  "jupiter",
  "jito",
  "kamino",
  "orca",
  "raydium",
  "meteora",
] as const;

export type TxBuildableProtocol = (typeof TX_BUILDABLE_PROTOCOLS)[number];

export const PROTOCOL_TX_ACTION_KINDS = [
  "swap",
  "buy",
  "sell",
  "stake",
  "unstake",
  "kamino-supply",
  "kamino-borrow",
  "kamino-repay",
  "kamino-withdraw",
  "lp-deposit",
  "lp-withdraw",
] as const;

export type ProtocolTxActionKind = (typeof PROTOCOL_TX_ACTION_KINDS)[number];

const PROTOCOL_TX_INPUT_ACTION_KINDS = [
  ...PROTOCOL_TX_ACTION_KINDS,
  "kamino-collateral",
] as const;

const OptionalPubkey = (fieldName: string) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => {
      if (typeof v !== "string") return undefined;
      const trimmed = v.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    })
    .refine(
      (v) => v === undefined || isValidSolanaPubkey(v),
      `Invalid ${fieldName}`
    );

export const ProtocolTxRequestSchema = z.object({
  protocol: z.enum(TX_BUILDABLE_PROTOCOLS),
  actionKind: z
    .enum(PROTOCOL_TX_INPUT_ACTION_KINDS)
    .transform((value): ProtocolTxActionKind =>
      value === "kamino-collateral" ? "kamino-borrow" : value
    )
    .optional(),
  userPublicKey: z
    .string()
    .trim()
    .refine(isValidSolanaPubkey, "Valid userPublicKey is required"),
  inputMint: OptionalPubkey("inputMint"),
  outputMint: OptionalPubkey("outputMint"),
  outputSymbol: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) =>
      typeof v === "string" && v.trim().length > 0
        ? v.trim().slice(0, 32)
        : undefined
    ),
  poolAddress: OptionalPubkey("poolAddress"),
  /** Optional client-generated ephemeral pubkey for Orca/Raydium/Meteora new position NFT / account */
  positionMint: OptionalPubkey("positionMint"),
  /** Existing position PDA or NFT mint address for LP withdraw/close */
  positionAddress: OptionalPubkey("positionAddress"),
  amountUsd: z.coerce
    .number()
    .finite()
    .min(0.5, "amountUsd must be at least 0.5")
    .max(10_000_000, "amountUsd must not exceed 10,000,000")
    .optional(),
  inputAmountUi: z.coerce
    .number()
    .finite()
    .positive()
    .max(100_000_000)
    .optional(),
  amountRaw: z
    .string()
    .trim()
    .max(30)
    .regex(/^\d+$/)
    .optional(),
  /** Kamino collateral + borrow combined action parameters */
  collateralMint: OptionalPubkey("collateralMint"),
  collateralAmountUi: z.coerce
    .number()
    .finite()
    .min(0, "collateralAmountUi must be >= 0")
    .max(100_000_000)
    .optional(),
  collateralAmountUsd: z.coerce
    .number()
    .finite()
    .positive()
    .max(100_000_000)
    .optional(),
  /** Explicit Kamino borrow-only mode against existing obligation collateral */
  borrowOnly: z.boolean().optional(),
  borrowMint: OptionalPubkey("borrowMint"),
  borrowAmountUsd: z.coerce
    .number()
    .finite()
    .positive()
    .max(10_000_000)
    .optional(),
  rangePct: z.coerce.number().finite().min(1).max(95).optional(),
  lowerRangePct: z.coerce.number().finite().min(1).max(95).optional(),
  upperRangePct: z.coerce.number().finite().min(1).max(200).optional(),
  slippageBps: z.coerce.number().int().min(1).max(5_000).optional().default(100),
  priorityFeeTier: z
    .enum(["auto", "fast", "turbo"])
    .optional()
    .default("auto"),
  jitoMev: z.boolean().optional().default(false),
  expectedOutAmountRaw: z
    .string()
    .trim()
    .max(30)
    .regex(/^\d+$/)
    .optional(),
  riskOverrideConfirmed: z.boolean().optional().default(false),
  /** True when called from /api/protocol-simulate public dry-run */
  dryRunMode: z.boolean().optional().default(false),
});

export type ProtocolTxRequest = z.infer<typeof ProtocolTxRequestSchema>;

export interface BuiltProtocolTransaction {
  transactionBase64: string;
  labelVi: string;
  labelEn: string;
  lastValidBlockHeight: number | null;
  /** Pubkeys of any client-generated ephemeral keypairs that must partial-sign before wallet submission */
  requiredClientSigners: string[];
  /** Newly created position NFT mint or position account address (if applicable) */
  positionMint: string | null;
}

export interface ProtocolSimulationEvidence {
  currentBlockHeight?: number;
  ok: boolean;
  rpcErr: unknown | null;
  errSummary: string | null;
  slot: number | null;
  unitsConsumed: number | null;
  programsInvoked: string[];
  programIdsInvoked?: string[];
  logs: string[];
  targetProgramId: string;
  targetProgramInvoked: boolean;
  rpcEndpointLabel: string;
  /** True ONLY in dryRunMode when target program WAS invoked and failed solely on public signer balance/ATA/obligation state */
  signerBalanceLimited?: boolean;
}

export interface ProtocolTxResponse {
  ok: boolean;
  protocol: TxBuildableProtocol;
  protocolLabel: string;
  actionKind: ProtocolTxActionKind;
  transactions: BuiltProtocolTransaction[];
  simulation: ProtocolSimulationEvidence;
  dryRunResized?: boolean;
  inAmountUi: number | null;
  outAmountUi: number | null;
  outAmountRaw: string | null;
  outSymbol: string | null;
  priceImpactPct: number | null;
  routeLabels: string[];
  poolAddress: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  lpDepositSplit: LpDepositSplitPreview | null;
  verifiedProgramId: string;
  verifiedProgramName: string;
  summaryVi: string;
  summaryEn: string;
  warningVi: string | null;
  warningEn: string | null;
  solscanUrl: string;
  deepLinkUrl: string;
  deepLinkLabel: string;
  latencyMs: number;
  error?: string;
  code?: string;
}

export interface OnChainDefiPosition {
  id: string;
  protocol: "kamino" | "orca" | "raydium" | "meteora" | "jito";
  protocolLabel: string;
  kind: "lending-deposit" | "lending-borrow" | "clmm-lp" | "liquid-staking";
  label: string;
  mint?: string;
  positionAddress?: string;
  poolAddress?: string;
  amountUi?: number;
  symbol: string;
  valueUsd: number;
  metaText?: string;
  solscanUrl: string;
}

export function getTargetProgramIdForProtocol(
  protocol: TxBuildableProtocol
): string {
  return PROTOCOL_PROGRAM_IDS[protocol].programId;
}

export function isTargetProgramInvoked(
  programsInvoked: ReadonlyArray<string>,
  targetProgramId: string
): boolean {
  return programsInvoked.includes(targetProgramId);
}
