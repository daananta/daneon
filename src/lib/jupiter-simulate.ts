import { positiveAtoms } from "./swap-intent";
import { z } from "zod";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

/**
 * Well-known public Solana Mainnet account (Binance Solana Vault) holding active
 * SOL & USDC balances so read-only `simulateTransaction` dry-runs succeed cleanly
 * without requiring a connected wallet, signature, or funds.
 */
export const PUBLIC_DRY_RUN_SIGNER =
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

export const MAX_SIMULATION_LOG_LINES = 60;

export const DEFAULT_SOLANA_RPC_FALLBACKS: readonly string[] = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
];

export type JupiterSimulationMode = "connected-wallet" | "public-dry-run";

export interface JupiterSimulateResponse {
  ok: boolean;
  rpcErr: unknown | null;
  errSummary: string | null;
  slot: number | null;
  unitsConsumed: number | null;
  logs: string[];
  programsInvoked: string[];
  outAmount: string | null;
  priceImpactPct: number | null;
  routeLabels: string[];
  simulationMode: JupiterSimulationMode;
  simulatedSigner: string;
  simulatedAmountRaw?: string;
  isDownscaledDryRun?: boolean;
  signerBalanceLimited?: boolean;
  rpcEndpointLabel: string;
  latencyMs: number;
  error?: string;
}

export const KNOWN_SOLANA_PROGRAMS: Readonly<Record<string, string>> = {
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter v6",
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: "Kamino Lend",
  FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr: "Kamino Farms",
  SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy: "Jito Stake Pool",
  AddressLookupTab1e1111111111111111111111111: "Address Lookup Table",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca Whirlpool",
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "Raydium CLMM",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM v4",
  routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS: "Raydium Route",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM",
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: "Meteora Pools",
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: "Meteora DAMM v2",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token",
  ComputeBudget111111111111111111111111111111: "ComputeBudget",
  "11111111111111111111111111111111": "System Program",
  PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY: "Phoenix",
  opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb: "OpenBook v2",
  "2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c": "Lifinity v2",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap AMM",
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "Pump.fun",
  BiSoNHVpsVZW2F7rx2eQ59yQwKxzU5NvBcmKshCSUypi: "BisonFi",
  SoLFiHG9TfgtdUXUjWAxi3LtvYuFyDLVhBWxdMZxyCe: "SolFi",
  "9H6tua7jkLhdm3w8BvgpTn5LZNU7g4ZynDmCiNN3q6Rp": "HumidiFi",
  TessVdML9pBGgG9yGks7o4HewRaXVAMuoVj4x83GLQH: "Tessera",
  obriQD1zbpyLz95G5n7nJe6a4DPjpFwa5XYPoNm113y: "Obric v2",
  ZERor4xhbUycZ6gb9ntrhqscUcZmAbQDjEAtCf4hbZY: "ZeroFi",
  MERLuDFBMmsHnsBPZw2sDQZHvXFMwp8EdjudcU2HKky: "Mercurial",
  SwaPpA9LAaLfeLi3a68M4DjnLqgtticKg6CnyNwgAC8: "Token Swap",
};

const OptionalUserPublicKeySchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  .refine(
    (value) => value === undefined || isValidSolanaPubkey(value),
    "Invalid userPublicKey"
  );

export const JupiterSimulateRequestSchema = z
  .object({
    inputMint: z.string().trim().refine(isValidSolanaPubkey, "Invalid inputMint"),
    outputMint: z
      .string()
      .trim()
      .refine(isValidSolanaPubkey, "Invalid outputMint"),
    amountRaw: z
      .union([
        z
          .string()
          .trim()
          .max(30, "amountRaw must be at most 30 digits")
          .regex(/^\d+$/, "amountRaw must be a positive integer string"),
        z.number().int().positive(),
      ])
      .transform((value) => String(value))
      .refine((value) => value.length <= 30, "amountRaw must be at most 30 digits")
      .refine((value) => {
        try {
          return BigInt(value) > BigInt(0);
        } catch {
          return false;
        }
      }, "amountRaw must be greater than zero"),
    slippageBps: z.coerce.number().int().min(1).max(5000).optional().default(50),
    priorityFeeTier: z.enum(["auto", "fast", "turbo"]).optional().default("auto"),
    jitoMev: z.boolean().optional().default(false),
    userPublicKey: OptionalUserPublicKeySchema,
  })
  .refine((data) => data.inputMint !== data.outputMint, {
    message: "inputMint and outputMint must differ",
    path: ["outputMint"],
  });

export type JupiterSimulateRequest = z.infer<typeof JupiterSimulateRequestSchema>;

const PROGRAM_INVOKE_RE =
  /^Program\s+([1-9A-HJ-NP-Za-km-z]{32,44})\s+invoke\s+\[\d+\]/;

function shortenProgramId(programId: string): string {
  if (programId.length <= 10) return programId;
  return `${programId.slice(0, 4)}…${programId.slice(-4)}`;
}

/**
 * Extracts ordered, deduplicated raw Solana base58 program IDs invoked
 * during transaction simulation from BPF runtime logs.
 */
export function extractInvokedProgramIdsFromLogs(
  logs: ReadonlyArray<string> | null | undefined
): string[] {
  if (!Array.isArray(logs) || logs.length === 0) return [];
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const line of logs) {
    if (typeof line !== "string") continue;
    const match = PROGRAM_INVOKE_RE.exec(line.trim());
    if (!match) continue;
    const programId = match[1];
    if (!seen.has(programId)) {
      seen.add(programId);
      ordered.push(programId);
    }
  }

  return ordered;
}

/**
 * Extracts ordered, deduplicated human-readable Solana program names invoked
 * during transaction simulation from BPF runtime logs.
 */
export function extractInvokedProgramsFromLogs(
  logs: ReadonlyArray<string> | null | undefined
): string[] {
  if (!Array.isArray(logs) || logs.length === 0) return [];
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const line of logs) {
    if (typeof line !== "string") continue;
    const match = PROGRAM_INVOKE_RE.exec(line.trim());
    if (!match) continue;
    const programId = match[1];
    const label = KNOWN_SOLANA_PROGRAMS[programId] ?? shortenProgramId(programId);
    if (!seen.has(label)) {
      seen.add(label);
      ordered.push(label);
    }
  }

  return ordered;
}

const KNOWN_CUSTOM_ERROR_HINTS: Readonly<Record<number, string>> = {
  1: "InsufficientFunds (0x1): Signer lacks enough token or SOL balance for this swap.",
  3012: "AccountNotInitialized (3012 / 0xbc4): Required token or protocol account is not initialized.",
  6001: "SlippageToleranceExceeded (6001 / 0x1771): Pool quote moved past max slippage.",
  6002: "NotEnoughAccountKeys (6002): Swap route account keys mismatch.",
  6008: "RouteNotFound / EmptyRoute (6008): Liquidity route became stale.",
  6017: "ExactOutAmountNotMatched (6017): Output amount no longer matches route.",
  6024: "InsufficientFunds (6024 / 0x1788): Signer lacks enough token balance for this swap.",
};

const NON_BALANCE_HARD_SIM_ERR_RE =
  /Slippage|\b(?:6001|6002|6008|6009|6017|6069)\b|0x0*(?:11|1771|1772|1778|1779|1781|17b5)\b|(?:Custom\s*[:(]\s*|custom(?:\s+program)?\s+error\s*:?\s*|Error\s+Number\s*:\s*)17\b|RouteNotFound|EmptyRoute|NotEnoughAccountKeys|ExactOutAmountNotMatched|Reserve\s*(?:is\s+)?Stale|InvalidTick|TickArray|InvalidProgramId|AccountFrozen|account\s+is\s+frozen|\bfrozen\b|Invalid\s*Mint|Illegal\s*Owner|Owner\s*Mismatch|Transfer\s*Hook|Constraint/i;

const PUBLIC_DRY_RUN_BALANCE_ERR_TEXT_RE =
  /InsufficientFunds|insufficient\s+(?:funds|lamports)|AccountNotFound|account\s+not\s+found|AccountNotInitialized|uninitialized\s+account|(?:missing|uninitialized|no)\s+token\s+account|not\s+enough(?:\s+(?:funds|balance|lamports|tokens?|sol|usdc))?|public\s+dry-run\s+signer\s+has\s+0\s+balance|custom(?:\s+program)?\s+error:\s*0x(?:1|bc4|1788|1789)\b|custom(?:\s+error)?\s*(?:1|3012|6024|6025)\b|(?:\bCustom:\s*(?:1|3012|6024|6025)\b)|\b(?:0x1|0xbc4|0x1788|0x1789|3012|6024|6025)\b/i;

const PUBLIC_DRY_RUN_BALANCE_CUSTOM_CODES = new Set([1, 3012, 6024, 6025]);
const NON_BALANCE_HARD_CUSTOM_CODES = new Set([17, 6001, 6002, 6008, 6009, 6017, 6069]);

function hasHardErrorInRpcValue(val: unknown, depth = 0): boolean {
  if (depth > 6 || val === null || val === undefined) return false;
  if (typeof val === "string") return NON_BALANCE_HARD_SIM_ERR_RE.test(val);
  if (Array.isArray(val)) return val.some((item) => hasHardErrorInRpcValue(item, depth + 1));
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if ("Custom" in rec) {
      const rawCustom = rec.Custom;
      const parsed =
        typeof rawCustom === "number"
          ? rawCustom
          : typeof rawCustom === "string" && /^\d+$/.test(rawCustom.trim())
            ? Number(rawCustom.trim())
            : NaN;
      if (Number.isInteger(parsed) && NON_BALANCE_HARD_CUSTOM_CODES.has(parsed)) {
        return true;
      }
    }
    for (const child of Object.values(rec)) {
      if (hasHardErrorInRpcValue(child, depth + 1)) return true;
    }
  }
  return false;
}

function hasCriticalNonBalanceSimError(params: {
  rpcErr?: unknown;
  logs?: ReadonlyArray<string> | null;
  errSummary?: string | null;
}): boolean {
  const { rpcErr, logs, errSummary } = params;
  const safeLogs = Array.isArray(logs) ? logs : [];
  const summary = typeof errSummary === "string" ? errSummary : "";

  if (summary && NON_BALANCE_HARD_SIM_ERR_RE.test(summary)) {
    return true;
  }
  if (
    safeLogs.some(
      (line) => typeof line === "string" && NON_BALANCE_HARD_SIM_ERR_RE.test(line)
    )
  ) {
    return true;
  }
  if (hasHardErrorInRpcValue(rpcErr)) {
    return true;
  }
  if (typeof rpcErr === "object" && rpcErr !== null) {
    try {
      const serialized = JSON.stringify(rpcErr);
      if (serialized && NON_BALANCE_HARD_SIM_ERR_RE.test(serialized)) {
        return true;
      }
    } catch {
      // Ignore non-serializable error payloads
    }
  }
  return false;
}

/**
 * Single Source of Truth (SSOT) detector for Solana `simulateTransaction` failures
 * caused solely by an unfunded or balance-capped public dry-run signer
 * (SPL Token 0x1 / Custom 1, Anchor AccountNotInitialized 3012 / 0xbc4,
 * Jupiter/SPL InsufficientFunds 6024 / 0x1788 / 6025, AccountNotFound).
 *
 * Genuine slippage, stale-oracle, tick-array, or route errors ALWAYS return false.
 */
export function isPublicDryRunBalanceShortageError(params: {
  rpcErr?: unknown;
  logs?: ReadonlyArray<string> | null;
  errSummary?: string | null;
}): boolean {
  if (hasCriticalNonBalanceSimError(params)) {
    return false;
  }

  const { rpcErr, logs, errSummary } = params;
  const safeLogs = Array.isArray(logs) ? logs : [];
  const summary = typeof errSummary === "string" ? errSummary : "";

  if (typeof rpcErr === "string" && PUBLIC_DRY_RUN_BALANCE_ERR_TEXT_RE.test(rpcErr)) {
    return true;
  }

  if (typeof rpcErr === "object" && rpcErr !== null) {
    const rec = rpcErr as Record<string, unknown>;
    if (Array.isArray(rec.InstructionError)) {
      const detail = rec.InstructionError[1];
      if (typeof detail === "string" && PUBLIC_DRY_RUN_BALANCE_ERR_TEXT_RE.test(detail)) {
        return true;
      }
      if (typeof detail === "object" && detail !== null) {
        const custom = (detail as Record<string, unknown>).Custom;
        if (typeof custom === "number" && PUBLIC_DRY_RUN_BALANCE_CUSTOM_CODES.has(custom)) {
          return true;
        }
      }
    }
  }

  if (summary && PUBLIC_DRY_RUN_BALANCE_ERR_TEXT_RE.test(summary)) {
    return true;
  }

  return safeLogs.some(
    (line) => typeof line === "string" && PUBLIC_DRY_RUN_BALANCE_ERR_TEXT_RE.test(line)
  );
}

/**
 * Single Source of Truth gate: returns true ONLY when a `public-dry-run` simulation
 * failed strictly due to the public dry-run signer lacking token/SOL balance or ATA
 * initialization, DESPITE returning a verified positive quote and invoking the target
 * protocol program.
 *
 * Strict safety invariant: NEVER returns true for `connected-wallet` mode or when
 * any critical non-balance risk error (frozen account, slippage, hook, stale reserve) is present.
 */
export function isPublicDryRunQuoteVerified(params: {
  simulationMode: "connected-wallet" | "public-dry-run" | "rpc-verify";
  ok: boolean;
  hasValidQuote: boolean;
  targetProgramInvoked?: boolean;
  signerBalanceLimited?: boolean;
  rpcErr?: unknown;
  logs?: ReadonlyArray<string> | null;
  errSummary?: string | null;
}): boolean {
  if (params.ok) return false;
  if (params.simulationMode !== "public-dry-run") return false;
  if (!params.hasValidQuote) return false;
  if (params.targetProgramInvoked === false) return false;
  if (hasCriticalNonBalanceSimError(params)) return false;
  if (params.signerBalanceLimited === true) return true;
  return isPublicDryRunBalanceShortageError({
    rpcErr: params.rpcErr,
    logs: params.logs,
    errSummary: params.errSummary,
  });
}

/** Missing JSON-RPC fields must never be treated as an explicit err: null. */
export function simulationEvidenceError(slot: number | null, rpcErr: unknown, invoked: boolean) {
  if (slot === null || !Number.isSafeInteger(slot) || slot <= 0) return "Missing simulation slot";
  if (rpcErr === undefined) return "Incomplete simulation result";
  if (!invoked) return "Target program invocation missing in simulation logs";
  return null;
}

/** Settlement requires evidence for this exact order, even for virtual balances. */
export function verifiedSimulationOutput(
  sim: Partial<JupiterSimulateResponse> & { targetProgramInvoked?: boolean },
  amountRaw: string,
  minimum: string,
  wallet?: string,
): string | null {
  const out = sim.outAmount;
  if (!positiveAtoms(out) || !positiveAtoms(minimum) || BigInt(out) < BigInt(minimum) ||
      !positiveAtoms(amountRaw) || sim.simulatedAmountRaw !== amountRaw ||
      sim.isDownscaledDryRun !== false || sim.targetProgramInvoked !== true ||
      !Number.isSafeInteger(sim.slot) || Number(sim.slot) <= 0 ||
      sim.simulatedSigner !== (wallet ?? PUBLIC_DRY_RUN_SIGNER) ||
      sim.simulationMode !== (wallet ? "connected-wallet" : "public-dry-run")) return null;
  if (sim.ok === true && sim.rpcErr === null) return out;
  if (!wallet && sim.ok === false && sim.rpcErr != null && sim.signerBalanceLimited === true &&
      isPublicDryRunQuoteVerified({ ...sim, ok: false, simulationMode: "public-dry-run", hasValidQuote: true })) return out;
  return null;
}

function extractLogErrorMessage(logs: ReadonlyArray<string>): string | null {
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const line = logs[i];
    if (typeof line !== "string") continue;

    if (/insufficient\s+(funds|lamports)/i.test(line)) {
      return "InsufficientFunds: Wallet does not hold enough input token or SOL balance.";
    }
    if (/slippage\s+tolerance\s+exceeded|exceeded\s+slippage/i.test(line)) {
      return "SlippageToleranceExceeded: Pool price moved beyond slippage tolerance.";
    }
    if (/account\s+not\s+found|uninitialized\s+account/i.test(line)) {
      return "AccountNotFound: Required token account (ATA) is missing or uninitialized.";
    }

    const anchorMatch =
      /AnchorError.*?Error Code:\s*([A-Za-z0-9_]+)\.\s*Error Number:\s*(\d+)\.\s*Error Message:\s*(.+)$/i.exec(
        line
      );
    if (anchorMatch) {
      return `${anchorMatch[1]} (${anchorMatch[2]}): ${anchorMatch[3].trim()}`;
    }

    const programErrorMatch = /Program log:\s*Error:\s*(.+)$/i.exec(line);
    if (programErrorMatch) {
      return programErrorMatch[1].trim();
    }
  }
  return null;
}

/**
 * Produces a concise, human-readable summary of a Solana `simulateTransaction`
 * `value.err` payload combined with BPF execution logs. Returns `null` when `err` is nullish.
 */
export function summarizeSimulationError(
  err: unknown,
  logs?: ReadonlyArray<string> | null
): string | null {
  if (err === null || err === undefined) return null;

  const safeLogs = Array.isArray(logs) ? logs : [];
  const logHint = extractLogErrorMessage(safeLogs);

  if (typeof err === "string") {
    if (/InsufficientFunds/i.test(err)) {
      return "InsufficientFunds: Wallet lacks enough SOL or input token balance.";
    }
    if (/AccountNotFound/i.test(err)) {
      return "AccountNotFound: Signer account has no SOL balance on Solana Mainnet.";
    }
    return logHint ? `${err} — ${logHint}` : err;
  }

  if (typeof err === "object" && err !== null) {
    const record = err as Record<string, unknown>;

    if (Array.isArray(record.InstructionError)) {
      const [ixIndex, detail] = record.InstructionError;
      const ixLabel =
        typeof ixIndex === "number" ? `Instruction #${ixIndex}` : "Instruction";

      if (typeof detail === "string") {
        if (/InsufficientFunds/i.test(detail)) {
          return `InsufficientFunds (${ixLabel}): Signer lacks enough input token or SOL balance.`;
        }
        if (/ComputationalBudgetExceeded/i.test(detail)) {
          return `ComputationalBudgetExceeded (${ixLabel}): Route exceeded compute unit limit.`;
        }
        return logHint ? `${detail} (${ixLabel}): ${logHint}` : `${detail} (${ixLabel})`;
      }

      if (typeof detail === "object" && detail !== null) {
        const detailRecord = detail as Record<string, unknown>;
        if (typeof detailRecord.Custom === "number") {
          const code = detailRecord.Custom;
          const hex = `0x${code.toString(16)}`;
          if (logHint) {
            const base = `${logHint} (${ixLabel}, Custom ${hex} / ${code})`;
            return code === 6024 && !/InsufficientFunds/i.test(base)
              ? `InsufficientFunds (6024 / 0x1788): ${base}`
              : base;
          }
          const knownHint = KNOWN_CUSTOM_ERROR_HINTS[code];
          if (knownHint) {
            return `${knownHint} (${ixLabel})`;
          }
          return `${ixLabel} failed with Custom error ${code} (${hex})`;
        }
      }
    }

    if (typeof record.message === "string" && record.message.trim().length > 0) {
      return record.message.trim();
    }
  }

  if (logHint) return logHint;

  try {
    const serialized = JSON.stringify(err);
    if (serialized && serialized !== "{}") {
      return serialized.length > 180
        ? `${serialized.slice(0, 177)}...`
        : serialized;
    }
  } catch {
    // Ignore serialization failure on non-JSON objects
  }

  return "Solana transaction simulation failed";
}

/**
 * Returns only the hostname of a Solana RPC endpoint so API keys in URL paths
 * or query parameters are never leaked to the client.
 */
export function sanitizeRpcEndpointLabel(rpcUrl: string): string {
  try {
    const parsed = new URL(rpcUrl);
    return parsed.hostname || "solana-rpc";
  } catch {
    return "solana-rpc";
  }
}

/**
 * Builds the ordered, deduplicated Solana RPC fallback chain skipping blank or
 * malformed URLs.
 */
export function resolveSolanaRpcCandidates(envRpcUrl?: string | null): string[] {
  const rawList = [envRpcUrl, ...DEFAULT_SOLANA_RPC_FALLBACKS];
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const candidate of rawList) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        valid.push(trimmed);
      }
    } catch {
      // Skip malformed URL entries
    }
  }

  return valid;
}
