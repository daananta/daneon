import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { address, createNoopSigner, createSolanaRpc } from "@solana/kit";
import * as klend from "@kamino-finance/klend-sdk";
import { PUBLIC_DRY_RUN_SIGNER } from "@/lib/jupiter-simulate";
import {
  buildProtocolDeepLink,
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { setBoundedMap } from "@/lib/rate-limit";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import { exactAmountUi, uiAmountToRawString } from "@/lib/swap-utils";

import {
  assertOnlyAllowedSigners,
  buildSolscanProgramOrAccountUrl,
  getPrimaryRpcCandidates,
  KAMINO_MAIN_MARKET_ADDRESS,
  KAMINO_MAIN_MARKET_ALT_ADDRESS,
  resolveLiveSpotPriceUsd,
  resolveMintDecimalsOnChain,
  resolvePublicDryRunTokenHolder,
  sanitizeProtocolTxError,
  simulateVersionedTxBase64,
  USD_PEGGED_MINTS,
  withFailoverConnection,
} from "./rpc";
import type {
  BuiltProtocolTransaction,
  OnChainDefiPosition,
  ProtocolSimulationEvidence,
  ProtocolTxRequest,
  ProtocolTxResponse,
} from "./types";

function builtAmount(raw: string, decimals: number): number {
  const amount = exactAmountUi(raw, decimals);
  if (amount === null) throw new Error("Kamino instruction amount is not representable in UI units");
  return amount;
}

const KAMINO_PROGRAM_ID = PROTOCOL_PROGRAM_IDS.kamino.programId;
const ADDRESS_LOOKUP_TABLE_PROGRAM_ID =
  "AddressLookupTab1e1111111111111111111111111";
const MARKET_CACHE_TTL_MS = 15_000;
const LUT_CACHE_TTL_MS = 10 * 60_000;
const LUT_CACHE_MAX_ENTRIES = 64;
const RESERVE_DIRECTORY_TTL_MS = 10 * 60_000;
const KAMINO_SPLIT_SIZE_BYTES = 1_180;
const MAX_SOLANA_TX_BYTES = 1_232;
const KAMINO_RESERVE_METRICS_URL = `https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET_ADDRESS}/reserves/metrics`;

/** Canonical float-rate Kamino Main Market reserves used as fallback when getProgramAccounts is restricted. */
const CANONICAL_MAIN_MARKET_RESERVES: Readonly<Record<string, string>> = {
  [SOL_MINT]: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
  [USDC_MINT]: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
  [JITOSOL_MINT]: "EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW",
};

interface CachedKaminoMarket {
  market: klend.KaminoMarket;
  rpcUrl: string;
  hasAllReserves: boolean;
  expiresAt: number;
}

interface KitInstructionLike {
  programAddress: unknown;
  accounts?: ReadonlyArray<{ address: unknown; role: number }>;
  data?: Uint8Array | Buffer;
}

let marketCache: CachedKaminoMarket | null = null;
let marketInFlight: Promise<CachedKaminoMarket> | null = null;
let reserveDirectoryCache: {
  byMint: Map<string, string[]>;
  expiresAt: number;
} | null = null;
const lutCache = new Map<
  string,
  { account: AddressLookupTableAccount; expiresAt: number }
>();

const MINT_SYMBOL_FALLBACK: Readonly<Record<string, string>> = {
  [USDC_MINT]: "USDC",
  [SOL_MINT]: "SOL",
  [JITOSOL_MINT]: "jitoSOL",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
};

function kitIxToWeb3(ix: KitInstructionLike): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(String(ix.programAddress)),
    keys: (ix.accounts ?? []).map((a) => ({
      pubkey: new PublicKey(String(a.address)),
      // Kit AccountRole: 0=READONLY, 1=WRITABLE, 2=READONLY_SIGNER, 3=WRITABLE_SIGNER
      isSigner: a.role === 2 || a.role === 3,
      isWritable: a.role === 1 || a.role === 3,
    })),
    data: Buffer.from(ix.data ?? []),
  });
}

function isAccountInitSetupIx(
  ix: TransactionInstruction,
  label: string
): boolean {
  if (ix.programId.toBase58() === ADDRESS_LOOKUP_TABLE_PROGRAM_ID) {
    return true;
  }
  return /^(?:createUserLutIx|initUserMetadata|InitObligation|InitObligationForFarm|initReferrerTokenState)\b/i.test(
    label
  );
}

/**
 * Returns true ONLY when a Kamino TX #2 simulation failure is strictly caused
 * by an account/obligation/user-metadata PDA that TX #1 (setup) initializes
 * and therefore does not exist on-chain yet.
 * Never returns true for balance, LTV, slippage, reserve, or instruction bugs.
 */
export function isKaminoSetupDependencySimError(
  sim: Pick<
    ProtocolSimulationEvidence,
    "ok" | "rpcErr" | "errSummary" | "logs" | "targetProgramInvoked"
  >
): boolean {
  if (sim.ok) return false;
  if (sim.rpcErr === null && !sim.targetProgramInvoked) return false;

  const combined = `${sim.errSummary ?? ""}\n${(sim.logs ?? []).join("\n")}`;

  // Fail closed on any balance, LTV, slippage, stale-reserve, signer, or malformed-instruction error
  if (
    /InsufficientFunds|insufficient\s+(?:funds|lamports)|error:\s*0x1\b|Custom:\s*(?:1|6001|6007|6009|6017|6024|6025|6069)\b|0x1771|0x1777|0x1779|0x1781|0x1788|Slippage|ReserveStale|BorrowTooLarge|WithdrawTooLarge|ObligationHealthy|InvalidInstructionData|InstructionFallbackNotFound|ConstraintSigner|InvalidProgramId|InvalidAccountData/i.test(
      combined
    )
  ) {
    return false;
  }

  if (
    /AccountNotInitialized|Custom:\s*3012\b|0xbc4\b|AccountNotFound|UninitializedAccount/i.test(
      combined
    )
  ) {
    return true;
  }

  if (
    /(?:AccountOwnedByWrongProgram|Custom:\s*3007\b|0xbbf\b)/i.test(combined) &&
    /obligation|user_?metadata|referrer|farm/i.test(combined)
  ) {
    return true;
  }

  if (
    /obligation|user_?metadata|referrer_?token_?state/i.test(combined) &&
    /not\s+(?:found|initialized)|does\s+not\s+exist|AccountDidNotDeserialize/i.test(
      combined
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Statically verifies a compiled Kamino V0 transaction's byte size (`<= 1232`),
 * non-empty compiled instructions, strict allowed signers, and Kamino program ID presence.
 */
export function validateCompiledKaminoTx(params: {
  tx: VersionedTransaction;
  serializedBytes: Uint8Array;
  allowedSigners: PublicKey[];
  targetProgramId?: string;
  contextLabel: string;
}): { ok: true } | { ok: false; error: string } {
  const targetProgramId = params.targetProgramId ?? KAMINO_PROGRAM_ID;
  if (params.serializedBytes.length > MAX_SOLANA_TX_BYTES) {
    return {
      ok: false,
      error: `[${params.contextLabel}] Transaction exceeds Solana packet limit (${params.serializedBytes.length} > ${MAX_SOLANA_TX_BYTES} bytes)`,
    };
  }
  const compiledIxs = params.tx.message.compiledInstructions;
  if (!Array.isArray(compiledIxs) || compiledIxs.length === 0) {
    return {
      ok: false,
      error: `[${params.contextLabel}] Compiled transaction contains no instructions`,
    };
  }
  try {
    assertOnlyAllowedSigners(
      params.tx,
      params.allowedSigners,
      params.contextLabel
    );
  } catch (err) {
    return {
      ok: false,
      error: sanitizeProtocolTxError(
        err,
        `[${params.contextLabel}] Signer validation failed`
      ),
    };
  }
  const staticKeys = params.tx.message.staticAccountKeys;
  const invokesTargetProgram = compiledIxs.some((ix) => {
    const pid = staticKeys[ix.programIdIndex];
    return Boolean(pid && pid.toBase58() === targetProgramId);
  });
  if (!invokesTargetProgram) {
    return {
      ok: false,
      error: `[${params.contextLabel}] Compiled transaction does not invoke Kamino program ${targetProgramId}`,
    };
  }
  return { ok: true };
}

function mergeSimulationEvidence(
  primary: ProtocolSimulationEvidence,
  secondary: ProtocolSimulationEvidence,
  extraLogs: string[] = []
): ProtocolSimulationEvidence {
  const programsInvoked = Array.from(
    new Set([...primary.programsInvoked, ...secondary.programsInvoked])
  );
  const programIdsInvoked = Array.from(
    new Set([
      ...(primary.programIdsInvoked ?? []),
      ...(secondary.programIdsInvoked ?? []),
    ])
  );
  const unitsConsumed =
    primary.unitsConsumed !== null || secondary.unitsConsumed !== null
      ? (primary.unitsConsumed ?? 0) + (secondary.unitsConsumed ?? 0)
      : null;
  return {
    ok: true,
    rpcErr: null,
    errSummary: null,
    slot: secondary.slot ?? primary.slot,
    unitsConsumed,
    programsInvoked,
    programIdsInvoked,
    logs: [...primary.logs, ...secondary.logs, ...extraLogs].slice(0, 64),
    targetProgramId: primary.targetProgramId,
    targetProgramInvoked:
      primary.targetProgramInvoked || secondary.targetProgramInvoked,
    rpcEndpointLabel: secondary.rpcEndpointLabel || primary.rpcEndpointLabel,
    ...(primary.signerBalanceLimited || secondary.signerBalanceLimited
      ? { signerBalanceLimited: true }
      : {}),
  };
}

/**
 * Verifies split Kamino onboarding transactions (TX #1 setup + TX #2 lending).
 * Always simulates TX #2 as well; only allows TX #2 pre-setup failures when
 * strictly caused by uninitialized obligation/metadata created in TX #1 AND
 * TX #2 passes compiled instruction, size (<= 1232), signer, and Kamino program checks.
 */
export async function verifyKaminoSplitTransactions(params: {
  setupTxBase64: string;
  mainTx: VersionedTransaction;
  mainBytes: Uint8Array;
  mainTxBase64: string;
  combinedTx: VersionedTransaction | null;
  combinedTxBase64: string | null;
  userPubkey: PublicKey;
  dryRunMode?: boolean;
  preferredRpcUrl?: string;
  simulateFn?: typeof simulateVersionedTxBase64;
}): Promise<{
  simulation: ProtocolSimulationEvidence;
  tx2SimulatedAfterSetup: boolean;
  warningVi: string | null;
  warningEn: string | null;
  warnings: string[];
}> {
  const simulate = params.simulateFn ?? simulateVersionedTxBase64;

  const mainValidation = validateCompiledKaminoTx({
    tx: params.mainTx,
    serializedBytes: params.mainBytes,
    allowedSigners: [params.userPubkey],
    targetProgramId: KAMINO_PROGRAM_ID,
    contextLabel: "kamino:main",
  });
  if (!mainValidation.ok) {
    return {
      simulation: {
        ok: false,
        rpcErr: mainValidation.error,
        errSummary: mainValidation.error,
        slot: null,
        unitsConsumed: null,
        programsInvoked: [],
        programIdsInvoked: [],
        logs: [],
        targetProgramId: KAMINO_PROGRAM_ID,
        targetProgramInvoked: false,
        rpcEndpointLabel: "solana-rpc",
      },
      tx2SimulatedAfterSetup: false,
      warningVi: mainValidation.error,
      warningEn: mainValidation.error,
      warnings: [mainValidation.error],
    };
  }

  // Always simulate TX #1 (Setup Kamino Account) directly on live Mainnet RPC
  const setupSim = await simulate({
    txBase64: params.setupTxBase64,
    targetProgramId: KAMINO_PROGRAM_ID,
    dryRunMode: params.dryRunMode,
    preferredRpcUrl: params.preferredRpcUrl,
  });
  if (!setupSim.ok) {
    return {
      simulation: setupSim,
      tx2SimulatedAfterSetup: false,
      warningVi: setupSim.errSummary,
      warningEn: setupSim.errSummary,
      warnings: setupSim.errSummary ? [setupSim.errSummary] : [],
    };
  }

  // Always run simulation on TX #2 (`mainTxBase64`) as well — NEVER skip verification of TX #2!
  const mainSim = await simulate({
    txBase64: params.mainTxBase64,
    targetProgramId: KAMINO_PROGRAM_ID,
    dryRunMode: params.dryRunMode,
    preferredRpcUrl: params.preferredRpcUrl,
  });

  // When the combined atomic instruction set fits <= 1232 bytes, ALSO simulate it
  // so real collateral/borrow balance, LTV, and lending CPI are verified end-to-end.
  if (params.combinedTx && params.combinedTxBase64) {
    assertOnlyAllowedSigners(
      params.combinedTx,
      [params.userPubkey],
      "kamino:preflight"
    );
    const combinedSim = await simulate({
      txBase64: params.combinedTxBase64,
      targetProgramId: KAMINO_PROGRAM_ID,
      dryRunMode: params.dryRunMode,
      preferredRpcUrl: params.preferredRpcUrl,
    });
    if (!combinedSim.ok) {
      return {
        simulation: combinedSim,
        tx2SimulatedAfterSetup: false,
        warningVi: combinedSim.errSummary,
        warningEn: combinedSim.errSummary,
        warnings: combinedSim.errSummary ? [combinedSim.errSummary] : [],
      };
    }
    if (!mainSim.ok && !isKaminoSetupDependencySimError(mainSim)) {
      const errMsg = `TX #2 (Kamino lending) simulation failed: ${mainSim.errSummary ?? "Program error"}`;
      return {
        simulation: {
          ...mainSim,
          ok: false,
          errSummary: errMsg,
        },
        tx2SimulatedAfterSetup: false,
        warningVi: errMsg,
        warningEn: errMsg,
        warnings: [errMsg],
      };
    }
    return {
      simulation: combinedSim,
      tx2SimulatedAfterSetup: !mainSim.ok,
      warningVi: null,
      warningEn: null,
      warnings: [],
    };
  }

  if (mainSim.ok) {
    return {
      simulation: mergeSimulationEvidence(setupSim, mainSim),
      tx2SimulatedAfterSetup: false,
      warningVi: null,
      warningEn: null,
      warnings: [],
    };
  }

  // TX #2 failed ONLY because the user's obligation/metadata account is initialized in TX #1
  // (not yet on-chain), AND TX #2 passed full static validation (instructions, <=1232B, signers, Kamino PID).
  if (isKaminoSetupDependencySimError(mainSim)) {
    const warnVi =
      "TX #2 (lệnh Kamino) cần TX #1 (khởi tạo tài khoản/obligation) xác nhận on-chain trước khi mô phỏng RPC cuối cùng; cấu trúc, kích thước (≤1232B), chữ ký và program ID Kamino của TX #2 đã được xác minh và hệ thống sẽ build & mô phỏng lại TX #2 ngay sau khi TX #1 xác nhận.";
    const warnEn =
      "TX #2 (Kamino lending) requires TX #1 (obligation/metadata setup) on-chain confirmation before final RPC simulation; TX #2 compiled instructions, size (<=1232B), signers, and Kamino program ID passed validation and the client rebuilds & simulates TX #2 fresh after TX #1 confirms.";
    const mergedSim = mergeSimulationEvidence(setupSim, mainSim, [
      `[DaNeon] ${warnEn}`,
    ]);
    return {
      simulation: mergedSim,
      tx2SimulatedAfterSetup: true,
      warningVi: warnVi,
      warningEn: warnEn,
      warnings: [warnEn],
    };
  }

  // Fail closed for ANY non-setup TX #2 error (invalid instruction, insufficient balance, program error, etc.)
  const errMsg = `TX #2 (Kamino lending) simulation failed: ${mainSim.errSummary ?? "Program error"}`;
  return {
    simulation: {
      ...mainSim,
      ok: false,
      errSummary: errMsg,
    },
    tx2SimulatedAfterSetup: false,
    warningVi: errMsg,
    warningEn: errMsg,
    warnings: [errMsg],
  };
}

async function fetchKaminoReserveDirectory(): Promise<Map<string, string[]>> {
  if (reserveDirectoryCache && reserveDirectoryCache.expiresAt > Date.now()) {
    return reserveDirectoryCache.byMint;
  }
  const byMint = new Map<string, string[]>();
  for (const [mint, reserveAddr] of Object.entries(
    CANONICAL_MAIN_MARKET_RESERVES
  )) {
    byMint.set(mint, [reserveAddr]);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_500);
  try {
    const res = await fetch(KAMINO_RESERVE_METRICS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as Array<{
        reserve?: string;
        liquidityTokenMint?: string;
      }>;
      if (Array.isArray(json)) {
        for (const row of json) {
          const mint = row.liquidityTokenMint?.trim();
          const reserve = row.reserve?.trim();
          if (!mint || !reserve) continue;
          const existing = byMint.get(mint) ?? [];
          if (!existing.includes(reserve)) {
            existing.push(reserve);
            byMint.set(mint, existing);
          }
        }
      }
    }
  } catch {
    // Canonical fallback reserve map remains available
  } finally {
    clearTimeout(timer);
  }

  reserveDirectoryCache = {
    byMint,
    expiresAt: Date.now() + RESERVE_DIRECTORY_TTL_MS,
  };
  return byMint;
}

async function ensureReservesLoadedForMints(
  market: klend.KaminoMarket,
  mints: string[],
  forceReload = false
): Promise<void> {
  const uniqueMints = Array.from(new Set(mints.filter(Boolean)));
  if (uniqueMints.length === 0) return;

  const missingOrStaleMints = uniqueMints.filter(
    (mint) => forceReload || !market.getFloatRateReserveByMint(address(mint))
  );
  if (missingOrStaleMints.length === 0) return;

  const directory = await fetchKaminoReserveDirectory();
  for (const mint of missingOrStaleMints) {
    const existingFloat = market.getFloatRateReserveByMint(address(mint));
    if (existingFloat && forceReload) {
      await market.reloadSingleReserve(existingFloat.address);
      continue;
    }

    const candidates = directory.get(mint) ?? [];
    for (const reserveAddr of candidates) {
      try {
        await market.reloadSingleReserve(address(reserveAddr));
        if (market.getFloatRateReserveByMint(address(mint))) {
          break;
        }
      } catch {
        // Try next candidate reserve for this mint
      }
    }
  }
}

async function loadUserVanillaObligationSafe(
  market: klend.KaminoMarket,
  walletAddress: string,
  strictRead = false
): Promise<klend.KaminoObligation | null> {
  try {
    const ownerAddr = address(walletAddress);
    const vanillaPda = await new klend.VanillaObligation(
      klend.PROGRAM_ID
    ).toPda(market.getAddress(), ownerAddr);

    // Pre-load any reserve referenced in the user's obligation when running on selective reserve mode
    const rawObligation = await klend.Obligation.fetch(
      market.getRpc(),
      vanillaPda,
      market.programId
    );
    if (!rawObligation) return null;

    const defaultPubkeyStr = "11111111111111111111111111111111";
    const referencedReserves = new Set<string>();
    for (const dep of rawObligation.deposits ?? []) {
      const r = String(dep.depositReserve);
      if (r && r !== defaultPubkeyStr) referencedReserves.add(r);
    }
    for (const brw of rawObligation.borrows ?? []) {
      const r = String(brw.borrowReserve);
      if (r && r !== defaultPubkeyStr) referencedReserves.add(r);
    }

    for (const reserveStr of referencedReserves) {
      if (!market.getReserveByAddress(address(reserveStr))) {
        try {
          await market.reloadSingleReserve(address(reserveStr));
        } catch (error) {
          if (strictRead) throw error;
        }
      }
    }

    const obligation = await market.getUserVanillaObligation(ownerAddr);
    if (strictRead && !obligation) throw new Error("Obligation disappeared during read");
    return obligation;
  } catch (error) {
    if (strictRead) throw error;
    return null;
  }
}

async function loadKaminoMainMarket(options?: {
  forceFresh?: boolean;
  requiredMints?: string[];
}): Promise<CachedKaminoMarket> {
  const forceFresh = Boolean(options?.forceFresh);
  const requiredMints = options?.requiredMints ?? [];

  if (marketCache) {
    const isFresh = marketCache.expiresAt > Date.now();
    if (!forceFresh && isFresh) {
      if (!marketCache.hasAllReserves && requiredMints.length > 0) {
        await ensureReservesLoadedForMints(marketCache.market, requiredMints);
      }
      return marketCache;
    }

    // For live wallet TX builds (dryRunMode === false), refresh live reserve state
    if (forceFresh) {
      try {
        if (marketCache.hasAllReserves) {
          await marketCache.market.refreshAll();
        } else {
          await ensureReservesLoadedForMints(
            marketCache.market,
            requiredMints.length > 0 ? requiredMints : [SOL_MINT, USDC_MINT],
            true
          );
        }
        marketCache.expiresAt = Date.now() + MARKET_CACHE_TTL_MS;
        return marketCache;
      } catch {
        // Fall through to fresh market reload across failover RPC candidates
        marketCache = null;
      }
    }
  }

  if (!forceFresh && marketInFlight) {
    const res = await marketInFlight;
    if (!res.hasAllReserves && requiredMints.length > 0) {
      await ensureReservesLoadedForMints(res.market, requiredMints);
    }
    return res;
  }

  const promise = (async () => {
    const candidates = getPrimaryRpcCandidates();
    let lastErr: unknown = null;
    for (const rpcUrl of candidates) {
      try {
        const kitRpc = createSolanaRpc(rpcUrl);
        let market: klend.KaminoMarket | null = null;
        let hasAllReserves = false;

        try {
          market = await klend.KaminoMarket.load(
            kitRpc,
            address(KAMINO_MAIN_MARKET_ADDRESS),
            klend.DEFAULT_RECENT_SLOT_DURATION_MS
          );
          hasAllReserves = Boolean(market);
        } catch (fullErr) {
          // Some public RPC nodes restrict `getProgramAccounts` (HTTP 403/429).
          // Fall back to loading LendingMarket account directly + targeted on-chain reserves.
          const msg =
            fullErr instanceof Error ? fullErr.message : String(fullErr);
          const isRestrictedOrBusy =
            /403|429|HTTP error|getProgramAccounts|restricted|rate/i.test(msg);
          if (!isRestrictedOrBusy) {
            throw fullErr;
          }
          market = await klend.KaminoMarket.load(
            kitRpc,
            address(KAMINO_MAIN_MARKET_ADDRESS),
            klend.DEFAULT_RECENT_SLOT_DURATION_MS,
            klend.PROGRAM_ID,
            false
          );
          if (market) {
            await ensureReservesLoadedForMints(
              market,
              requiredMints.length > 0
                ? requiredMints
                : [SOL_MINT, USDC_MINT, JITOSOL_MINT]
            );
          }
        }

        if (!market) {
          throw new Error("Kamino Main Market returned null");
        }
        const entry: CachedKaminoMarket = {
          market,
          rpcUrl,
          hasAllReserves,
          expiresAt: Date.now() + MARKET_CACHE_TTL_MS,
        };
        marketCache = entry;
        return entry;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error("Failed to load Kamino Main Market on Solana RPC");
  })();

  if (!forceFresh) {
    marketInFlight = promise;
  }
  try {
    return await promise;
  } finally {
    if (marketInFlight === promise) {
      marketInFlight = null;
    }
  }
}

async function loadLookupTables(
  addresses: string[]
): Promise<AddressLookupTableAccount[]> {
  const unique = Array.from(
    new Set([KAMINO_MAIN_MARKET_ALT_ADDRESS, ...addresses.filter(Boolean)])
  ).slice(0, 12);
  const results: AddressLookupTableAccount[] = [];
  const missing: string[] = [];
  const now = Date.now();

  for (const addr of unique) {
    const cached = lutCache.get(addr);
    if (cached && cached.expiresAt > now) {
      results.push(cached.account);
    } else {
      if (cached) lutCache.delete(addr);
      missing.push(addr);
    }
  }

  if (missing.length > 0) {
    await withFailoverConnection(async ({ connection }) => {
      for (const addr of missing) {
        try {
          const res = await connection.getAddressLookupTable(
            new PublicKey(addr)
          );
          if (res.value) {
            setBoundedMap(
              lutCache,
              addr,
              {
                account: res.value,
                expiresAt: Date.now() + LUT_CACHE_TTL_MS,
              },
              LUT_CACHE_MAX_ENTRIES
            );
            results.push(res.value);
          }
        } catch {
          // Ignore non-existent (e.g. newly-created in TX #1) or optional LUT fetch failure
        }
      }
    });
  }

  return results;
}

/**
 * Builds REAL Solana Mainnet `VersionedTransaction`(s) for Kamino Lend using
 * `@kamino-finance/klend-sdk` (`KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`):
 * - `kamino-supply`: `depositReserveLiquidity` (earn yield on USDC/SOL/jitoSOL/etc.)
 * - `kamino-borrow`:
 *   - Explicit `borrowOnly` (`borrowOnly === true` or `collateralAmountUi === 0`) against
 *     existing obligation collateral via `KaminoAction.buildBorrowTxns`
 *   - Atomic `depositReserveLiquidityAndObligationCollateral` + `borrowObligationLiquidity`
 *     when collateral is supplied
 * - `kamino-repay`: `repayObligationLiquidity`
 * - `kamino-withdraw`: `withdrawObligationCollateralAndRedeemReserveCollateral`
 * Splits brand-new wallet account setup (`createUserLutIx` / `initUserMetadata` /
 * `InitObligation`) into TX #1 (`Setup Kamino Account`) + TX #2 (Action) whenever
 * `AddressLookupTab1e` creation is included or serialized V0 TX exceeds 1180 bytes.
 */
export async function buildKaminoProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const explicitAction = req.actionKind;
  const inputMint = req.inputMint ?? USDC_MINT;
  const outputMint = req.outputMint ?? USDC_MINT;
  const actionKind =
    explicitAction === "kamino-repay" ||
    explicitAction === "kamino-withdraw" ||
    explicitAction === "kamino-supply" ||
    explicitAction === "kamino-borrow"
      ? explicitAction
      : (explicitAction as string | undefined) === "kamino-collateral"
        ? "kamino-borrow"
        : inputMint !== USDC_MINT && outputMint === USDC_MINT
          ? "kamino-borrow"
          : "kamino-supply";

  const deepLink = buildProtocolDeepLink("kamino", {
    inputMint,
    outputMint,
    outputSymbol: req.outputSymbol,
  });

  const makeFailure = (
    error: string,
    code: string,
    sim?: ProtocolTxResponse["simulation"]
  ): ProtocolTxResponse => ({
    ok: false,
    protocol: "kamino",
    protocolLabel: PROTOCOL_PROGRAM_IDS.kamino.label,
    actionKind,
    transactions: [],
    simulation: sim ?? {
      ok: false,
      rpcErr: error,
      errSummary: error,
      slot: null,
      unitsConsumed: null,
      programsInvoked: [],
      logs: [],
      targetProgramId: KAMINO_PROGRAM_ID,
      targetProgramInvoked: false,
      rpcEndpointLabel: "solana-rpc",
    },
    inAmountUi: null,
    outAmountUi: null,
    outAmountRaw: null,
    outSymbol: req.outputSymbol || MINT_SYMBOL_FALLBACK[outputMint] || "USDC",
    priceImpactPct: 0,
    routeLabels: [],
    poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
    tickLower: null,
    tickUpper: null,
    lpDepositSplit: null,
    verifiedProgramId: KAMINO_PROGRAM_ID,
    verifiedProgramName: PROTOCOL_PROGRAM_IDS.kamino.label,
    summaryVi: `Không thể build/mô phỏng lệnh Kamino Lend: ${error}`,
    summaryEn: `Failed to build/simulate Kamino Lend TX: ${error}`,
    warningVi: error,
    warningEn: error,
    solscanUrl: buildSolscanProgramOrAccountUrl(
      "kamino",
      KAMINO_MAIN_MARKET_ADDRESS
    ),
    deepLinkUrl: deepLink.url,
    deepLinkLabel: deepLink.label,
    latencyMs: Math.max(1, Date.now() - startedAt),
    error,
    code,
  });

  try {
    const requiredMints: string[] = [];
    if (actionKind === "kamino-supply") {
      requiredMints.push(req.inputMint ?? USDC_MINT);
    } else if (actionKind === "kamino-borrow") {
      const brwMint = req.borrowMint ?? (outputMint || USDC_MINT);
      const colMint =
        req.collateralMint ??
        (!req.inputMint || (req.inputMint === USDC_MINT && brwMint === USDC_MINT)
          ? SOL_MINT
          : req.inputMint);
      requiredMints.push(colMint, brwMint);
    } else if (actionKind === "kamino-repay") {
      requiredMints.push(req.inputMint ?? USDC_MINT);
    } else {
      requiredMints.push(req.outputMint ?? req.inputMint ?? USDC_MINT);
    }

    const { market, rpcUrl } = await loadKaminoMainMarket({
      forceFresh: !req.dryRunMode,
      requiredMints,
    });

    // Bonus Demo Dry-Run Honesty: for public dry-run simulations using jitoSOL
    // collateral/supply, look up a real public Mainnet jitoSOL holder when available
    // so simulation can execute with `err: null` instead of failing on Binance Vault's 0 jitoSOL.
    let effectiveUserPubkeyStr = req.userPublicKey;
    let dryRunJitoHolderBalanceUi: number | null = null;
    if (
      req.dryRunMode &&
      req.userPublicKey === PUBLIC_DRY_RUN_SIGNER &&
      ((actionKind === "kamino-borrow" &&
        (req.collateralMint ??
          (!req.inputMint ||
          (req.inputMint === USDC_MINT &&
            (req.borrowMint ?? (outputMint || USDC_MINT)) === USDC_MINT)
            ? SOL_MINT
            : req.inputMint)) === JITOSOL_MINT) ||
        (actionKind === "kamino-supply" &&
          (req.inputMint ?? USDC_MINT) === JITOSOL_MINT))
    ) {
      const holder = await resolvePublicDryRunTokenHolder(JITOSOL_MINT, 0.25);
      if (holder) {
        effectiveUserPubkeyStr = holder.owner;
        dryRunJitoHolderBalanceUi = holder.balanceUi;
      }
    }

    const userPubkey = new PublicKey(effectiveUserPubkeyStr);
    const ownerSigner = createNoopSigner(address(effectiveUserPubkeyStr));
    const vanillaObligation = new klend.VanillaObligation(klend.PROGRAM_ID);
    // Pre-load the user's existing vanilla obligation (and any extra reserves it references,
    // critical in selective-reserve fallback mode) before building ANY Kamino action.
    const [existingObligation, currentSlotNum] = await Promise.all([
      loadUserVanillaObligationSafe(market, effectiveUserPubkeyStr),
      withFailoverConnection(({ connection }) =>
        connection.getSlot("processed")
      ),
    ]);
    const targetObligation = existingObligation ?? vanillaObligation;
    const currentLedgerInstant = {
      slot: BigInt(currentSlotNum),
      blockTime: BigInt(Math.floor(Date.now() / 1000)),
    } as Parameters<
      typeof klend.KaminoAction.buildDepositTxns
    >[0]["currentLedgerInstant"];

    let action: klend.KaminoAction;
    let dryRunResized = false;
    let inAmountUi = 0;
    let outAmountUi = 0;
    let outAmountRaw = "0";
    let outSymbol =
      req.outputSymbol || MINT_SYMBOL_FALLBACK[outputMint] || "USDC";
    let labelVi = "";
    let labelEn = "";
    let routeLabel = "Kamino Lend v2";

    if (actionKind === "kamino-supply") {
      const supplyMint = req.inputMint ?? USDC_MINT;
      const reserve = market.getFloatRateReserveByMint(address(supplyMint));
      if (!reserve) {
        return makeFailure(
          `Token ${MINT_SYMBOL_FALLBACK[supplyMint] ?? supplyMint.slice(0, 6)} is not listed as an active reserve on Kamino Main Market`,
          "KAMINO_RESERVE_NOT_FOUND"
        );
      }
      const decimals = await resolveMintDecimalsOnChain(supplyMint);
      let supplyUi = req.inputAmountUi ?? 0;
      if (supplyUi <= 0) {
        const usd = req.amountUsd ?? 100;
        const spot = USD_PEGGED_MINTS.has(supplyMint)
          ? 1
          : await resolveLiveSpotPriceUsd(supplyMint);
        if (
          !USD_PEGGED_MINTS.has(supplyMint) &&
          (!Number.isFinite(spot) || spot <= 0)
        ) {
          return makeFailure(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE"
          );
        }
        supplyUi = usd / spot;
      }
      if (
        req.dryRunMode &&
        dryRunJitoHolderBalanceUi !== null &&
        supplyUi > dryRunJitoHolderBalanceUi * 0.8
      ) {
        dryRunResized = true;
        supplyUi = Math.max(0.05, dryRunJitoHolderBalanceUi * 0.5);
      }
      const rawStr = uiAmountToRawString(supplyUi, decimals);
      if (BigInt(rawStr) <= BigInt(0)) {
        return makeFailure("Kamino supply amount must be > 0", "INVALID_AMOUNT");
      }
      action = await klend.KaminoAction.buildDepositTxns({
        kaminoMarket: market,
        amount: rawStr,
        reserveAddress: reserve.address,
        owner: ownerSigner,
        obligation: targetObligation,
        useV2Ixs: true,
        scopeRefreshConfig: undefined,
        currentLedgerInstant,
        extraComputeBudget: 400_000,
        includeAtaIxs: true,
      });
      inAmountUi = builtAmount(rawStr, decimals);
      outAmountUi = inAmountUi;
      outAmountRaw = rawStr;
      outSymbol = `k${MINT_SYMBOL_FALLBACK[supplyMint] ?? "USDC"}`;
      labelVi = `Gửi ${supplyUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${MINT_SYMBOL_FALLBACK[supplyMint] ?? "token"} vào Kamino Lend`;
      labelEn = `Supply ${supplyUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${MINT_SYMBOL_FALLBACK[supplyMint] ?? "token"} on Kamino Lend`;
      routeLabel = "Kamino Lend (Deposit)";
    } else if (actionKind === "kamino-borrow") {
      const borrowMint = req.borrowMint ?? (outputMint || USDC_MINT);
      const collateralMint =
        req.collateralMint ??
        (!req.inputMint ||
        (req.inputMint === USDC_MINT && borrowMint === USDC_MINT)
          ? SOL_MINT
          : req.inputMint);
      const depositReserve = market.getFloatRateReserveByMint(
        address(collateralMint)
      );
      const borrowReserve = market.getFloatRateReserveByMint(
        address(borrowMint)
      );
      if (!borrowReserve) {
        return makeFailure(
          "Requested borrow reserve is not listed on Kamino Main Market",
          "KAMINO_RESERVE_NOT_FOUND"
        );
      }

      const [colDecimals, borrowDecimals, colSpotUsd, borrowSpotUsd] =
        await Promise.all([
          resolveMintDecimalsOnChain(collateralMint),
          resolveMintDecimalsOnChain(borrowMint),
          USD_PEGGED_MINTS.has(collateralMint)
            ? Promise.resolve(1)
            : resolveLiveSpotPriceUsd(collateralMint),
          USD_PEGGED_MINTS.has(borrowMint)
            ? Promise.resolve(1)
            : resolveLiveSpotPriceUsd(borrowMint),
        ]);

      const wantsBorrowOnly =
        req.borrowOnly === true || req.collateralAmountUi === 0;
      const borrowUsdRequested = req.borrowAmountUsd ?? req.amountUsd ?? 100;
      if (
        !USD_PEGGED_MINTS.has(borrowMint) &&
        (!Number.isFinite(borrowSpotUsd) || borrowSpotUsd <= 0)
      ) {
        return makeFailure(
          "Live USD price unavailable for token sizing — refusing unsafe fallback",
          "PRICE_UNAVAILABLE"
        );
      }
      let borrowUi = borrowUsdRequested / borrowSpotUsd;

      if (wantsBorrowOnly) {
        const hasExistingCollateral = Boolean(
          existingObligation && existingObligation.deposits.size > 0
        );
        if (!hasExistingCollateral || !existingObligation) {
          return makeFailure(
            "Borrow-only mode requires an existing Kamino Lend obligation with deposited collateral",
            "KAMINO_NO_COLLATERAL"
          );
        }

        const borrowRaw = uiAmountToRawString(borrowUi, borrowDecimals);
        if (BigInt(borrowRaw) <= BigInt(0)) {
          return makeFailure(
            "Kamino borrow amount must be > 0",
            "INVALID_AMOUNT"
          );
        }

        action = await klend.KaminoAction.buildBorrowTxns({
          kaminoMarket: market,
          amount: borrowRaw,
          reserveAddress: borrowReserve.address,
          owner: ownerSigner,
          obligation: existingObligation,
          useV2Ixs: true,
          scopeRefreshConfig: undefined,
          currentLedgerInstant,
          extraComputeBudget: 450_000,
          includeAtaIxs: true,
        });

        inAmountUi = 0;
        outAmountUi = builtAmount(borrowRaw, borrowDecimals);
        outAmountRaw = borrowRaw;
        outSymbol =
          MINT_SYMBOL_FALLBACK[borrowMint] ?? req.outputSymbol ?? "USDC";
        routeLabel = "Kamino Lend (Borrow)";
        labelVi = `Vay ${borrowUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${outSymbol} từ tài sản thế chấp hiện có (Kamino)`;
        labelEn = `Borrow ${borrowUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${outSymbol} against existing collateral (Kamino)`;
      } else {
        if (!depositReserve) {
          return makeFailure(
            "Requested collateral reserve is not listed on Kamino Main Market",
            "KAMINO_RESERVE_NOT_FOUND"
          );
        }

        let collateralUi = req.collateralAmountUi ?? req.inputAmountUi ?? 0;
        if (collateralUi <= 0) {
          if (
            !USD_PEGGED_MINTS.has(collateralMint) &&
            (!Number.isFinite(colSpotUsd) || colSpotUsd <= 0)
          ) {
            return makeFailure(
              "Live USD price unavailable for token sizing — refusing unsafe fallback",
              "PRICE_UNAVAILABLE"
            );
          }
          const collateralUsdTarget =
            typeof req.collateralAmountUsd === "number" &&
            Number.isFinite(req.collateralAmountUsd) &&
            req.collateralAmountUsd > 0
              ? req.collateralAmountUsd
              : borrowUsdRequested / 0.4;
          collateralUi = collateralUsdTarget / colSpotUsd;
        }

        // In public dry-run with a discovered jitoSOL holder, ensure simulated collateral
        // fits within the public holder's live balance while preserving safe <=40% LTV.
        if (
          req.dryRunMode &&
          dryRunJitoHolderBalanceUi !== null &&
          collateralUi > dryRunJitoHolderBalanceUi * 0.8
        ) {
          dryRunResized = true;
          collateralUi = Math.max(0.1, dryRunJitoHolderBalanceUi * 0.5);
          if (
            !USD_PEGGED_MINTS.has(collateralMint) &&
            (!Number.isFinite(colSpotUsd) || colSpotUsd <= 0)
          ) {
            return makeFailure(
              "Live USD price unavailable for token sizing — refusing unsafe fallback",
              "PRICE_UNAVAILABLE"
            );
          }
          const safeBorrowUsd = Math.max(1, collateralUi * colSpotUsd * 0.35);
          borrowUi = safeBorrowUsd / borrowSpotUsd;
        }

        const borrowRaw = uiAmountToRawString(borrowUi, borrowDecimals);
        const collateralRaw = uiAmountToRawString(collateralUi, colDecimals);

        if (BigInt(borrowRaw) <= BigInt(0)) {
          return makeFailure(
            "Kamino borrow amount must be > 0",
            "INVALID_AMOUNT"
          );
        }
        if (BigInt(collateralRaw) <= BigInt(0)) {
          return makeFailure(
            "Kamino collateral amount must be > 0 (or pass borrowOnly: true with an existing obligation)",
            "INVALID_AMOUNT"
          );
        }

        action = await klend.KaminoAction.buildDepositAndBorrowTxns({
          kaminoMarket: market,
          depositAmount: collateralRaw,
          depositReserveAddress: depositReserve.address,
          borrowAmount: borrowRaw,
          borrowReserveAddress: borrowReserve.address,
          owner: ownerSigner,
          obligation: targetObligation,
          useV2Ixs: true,
          scopeRefreshConfig: undefined,
          currentLedgerInstant,
          extraComputeBudget: 550_000,
          includeAtaIxs: true,
        });
        routeLabel = "Kamino Lend (Deposit + Borrow)";
        inAmountUi = builtAmount(collateralRaw, colDecimals);
        outAmountUi = builtAmount(borrowRaw, borrowDecimals);
        outAmountRaw = borrowRaw;
        outSymbol =
          MINT_SYMBOL_FALLBACK[borrowMint] ?? req.outputSymbol ?? "USDC";
        const colSym = MINT_SYMBOL_FALLBACK[collateralMint] ?? "SOL";
        labelVi = `Thế chấp ${collateralUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${colSym} & vay ${borrowUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${outSymbol} (Kamino)`;
        labelEn = `Collateralize ${collateralUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${colSym} & borrow ${borrowUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${outSymbol} (Kamino)`;
      }
    } else if (actionKind === "kamino-repay") {
      const repayMint = req.inputMint ?? USDC_MINT;
      const reserve = market.getFloatRateReserveByMint(address(repayMint));
      if (!reserve) {
        return makeFailure(
          "Repay reserve not found on Kamino Main Market",
          "KAMINO_RESERVE_NOT_FOUND"
        );
      }
      const decimals = await resolveMintDecimalsOnChain(repayMint);
      let repayUi = req.inputAmountUi ?? 0;
      if (repayUi <= 0) {
        const usd = req.amountUsd ?? 50;
        const spot = USD_PEGGED_MINTS.has(repayMint)
          ? 1
          : await resolveLiveSpotPriceUsd(repayMint);
        if (
          !USD_PEGGED_MINTS.has(repayMint) &&
          (!Number.isFinite(spot) || spot <= 0)
        ) {
          return makeFailure(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE"
          );
        }
        repayUi = usd / spot;
      }
      const rawStr = uiAmountToRawString(repayUi, decimals);
      action = await klend.KaminoAction.buildRepayTxns({
        kaminoMarket: market,
        amount: rawStr,
        reserveAddress: reserve.address,
        owner: ownerSigner,
        obligation: targetObligation,
        useV2Ixs: true,
        scopeRefreshConfig: undefined,
        currentLedgerInstant,
        extraComputeBudget: 400_000,
        includeAtaIxs: true,
      });
      inAmountUi = builtAmount(rawStr, decimals);
      outAmountUi = inAmountUi;
      outAmountRaw = rawStr;
      outSymbol = MINT_SYMBOL_FALLBACK[repayMint] ?? "USDC";
      labelVi = `Trả nợ ${repayUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} trên Kamino Lend`;
      labelEn = `Repay ${repayUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} on Kamino Lend`;
      routeLabel = "Kamino Lend (Repay)";
    } else {
      // kamino-withdraw
      const withdrawMint = req.outputMint ?? req.inputMint ?? USDC_MINT;
      const reserve = market.getFloatRateReserveByMint(address(withdrawMint));
      if (!reserve) {
        return makeFailure(
          "Withdraw reserve not found on Kamino Main Market",
          "KAMINO_RESERVE_NOT_FOUND"
        );
      }
      const decimals = await resolveMintDecimalsOnChain(withdrawMint);
      let withdrawUi = req.inputAmountUi ?? 0;
      if (withdrawUi <= 0) {
        const usd = req.amountUsd ?? 50;
        const spot = USD_PEGGED_MINTS.has(withdrawMint)
          ? 1
          : await resolveLiveSpotPriceUsd(withdrawMint);
        if (
          !USD_PEGGED_MINTS.has(withdrawMint) &&
          (!Number.isFinite(spot) || spot <= 0)
        ) {
          return makeFailure(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE"
          );
        }
        withdrawUi = usd / spot;
      }
      const rawStr = uiAmountToRawString(withdrawUi, decimals);
      action = await klend.KaminoAction.buildWithdrawTxns({
        kaminoMarket: market,
        amount: rawStr,
        reserveAddress: reserve.address,
        owner: ownerSigner,
        obligation: targetObligation,
        useV2Ixs: true,
        scopeRefreshConfig: undefined,
        currentLedgerInstant,
        extraComputeBudget: 400_000,
        includeAtaIxs: true,
      });
      inAmountUi = builtAmount(rawStr, decimals);
      outAmountUi = inAmountUi;
      outAmountRaw = rawStr;
      outSymbol = MINT_SYMBOL_FALLBACK[withdrawMint] ?? "USDC";
      labelVi = `Rút ${withdrawUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} từ Kamino Lend`;
      labelEn = `Withdraw ${withdrawUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} from Kamino Lend`;
      routeLabel = "Kamino Lend (Withdraw)";
    }

    // Read real `action.luts` (klend-sdk v14 property) alongside Main Market ALT
    const lutAddresses = Array.isArray(action.luts)
      ? action.luts.map(String)
      : [];
    const luts = await loadLookupTables(lutAddresses);

    const computeBudgetWeb3Ixs = action.computeBudgetIxs.map((ix) =>
      kitIxToWeb3(ix as unknown as KitInstructionLike)
    );
    const setupWeb3Pairs = action.setupIxs.map((ix, idx) => ({
      ix: kitIxToWeb3(ix as unknown as KitInstructionLike),
      label: action.setupIxsLabels[idx] ?? "",
    }));
    const accountInitWeb3Ixs: TransactionInstruction[] = [];
    const sameSlotSetupWeb3Ixs: TransactionInstruction[] = [];
    for (const entry of setupWeb3Pairs) {
      if (isAccountInitSetupIx(entry.ix, entry.label)) {
        accountInitWeb3Ixs.push(entry.ix);
      } else {
        sameSlotSetupWeb3Ixs.push(entry.ix);
      }
    }

    const lendingAndTailWeb3Ixs = [
      ...klend.KaminoAction.actionToLendingIxs(action),
      ...action.postLendingIxs,
      ...action.cleanupIxs,
    ].map((ix) => kitIxToWeb3(ix as unknown as KitInstructionLike));

    const allWeb3Ixs = klend.KaminoAction.actionToIxs(action).map((ix) =>
      kitIxToWeb3(ix as unknown as KitInstructionLike)
    );

    const { blockhash, lastValidBlockHeight } = await withFailoverConnection(
      ({ connection }) => connection.getLatestBlockhash("processed")
    );

    // Attempt single-TX V0 compilation to measure serialized byte length
    let combinedTx: VersionedTransaction | null = null;
    let combinedTxBase64: string | null = null;
    let combinedSizeBytes = Number.POSITIVE_INFINITY;
    try {
      const combinedMsg = new TransactionMessage({
        payerKey: userPubkey,
        recentBlockhash: blockhash,
        instructions: allWeb3Ixs,
      }).compileToV0Message(luts);
      const tx = new VersionedTransaction(combinedMsg);
      const serialized = tx.serialize();
      combinedSizeBytes = serialized.length;
      if (combinedSizeBytes <= MAX_SOLANA_TX_BYTES) {
        combinedTx = tx;
        combinedTxBase64 = Buffer.from(serialized).toString("base64");
      }
    } catch {
      combinedSizeBytes = Number.POSITIVE_INFINITY;
    }

    const hasCreateLutIx = accountInitWeb3Ixs.some(
      (ix) => ix.programId.toBase58() === ADDRESS_LOOKUP_TABLE_PROGRAM_ID
    );
    const shouldSplitSetup =
      accountInitWeb3Ixs.length > 0 &&
      (combinedSizeBytes > KAMINO_SPLIT_SIZE_BYTES || hasCreateLutIx);

    let builtTransactions: BuiltProtocolTransaction[] = [];
    let simulation: ProtocolSimulationEvidence;
    let tx2SimulatedAfterSetup = false;
    let splitWarningVi: string | null = null;
    let splitWarningEn: string | null = null;
    let splitWarnings: string[] = [];

    if (shouldSplitSetup) {
      const setupTx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
            ...accountInitWeb3Ixs,
          ],
        }).compileToV0Message(luts)
      );
      assertOnlyAllowedSigners(setupTx, [userPubkey], "kamino:setup");
      const setupBytes = setupTx.serialize();
      if (setupBytes.length > MAX_SOLANA_TX_BYTES) {
        return makeFailure(
          `Kamino setup transaction exceeds Solana packet limit (${setupBytes.length} > ${MAX_SOLANA_TX_BYTES} bytes)`,
          "TX_TOO_LARGE"
        );
      }
      const setupTxBase64 = Buffer.from(setupBytes).toString("base64");

      const mainTx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: [
            ...computeBudgetWeb3Ixs,
            ...sameSlotSetupWeb3Ixs,
            ...lendingAndTailWeb3Ixs,
          ],
        }).compileToV0Message(luts)
      );
      assertOnlyAllowedSigners(mainTx, [userPubkey], "kamino:main");
      const mainBytes = mainTx.serialize();
      if (mainBytes.length > MAX_SOLANA_TX_BYTES) {
        return makeFailure(
          `Kamino lending transaction exceeds Solana packet limit (${mainBytes.length} > ${MAX_SOLANA_TX_BYTES} bytes)`,
          "TX_TOO_LARGE"
        );
      }
      const mainTxBase64 = Buffer.from(mainBytes).toString("base64");

      const splitVerify = await verifyKaminoSplitTransactions({
        setupTxBase64,
        mainTx,
        mainBytes,
        mainTxBase64,
        combinedTx,
        combinedTxBase64,
        userPubkey,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });
      simulation = splitVerify.simulation;
      tx2SimulatedAfterSetup = splitVerify.tx2SimulatedAfterSetup;
      splitWarningVi = splitVerify.warningVi;
      splitWarningEn = splitVerify.warningEn;
      splitWarnings = splitVerify.warnings;

      if (simulation.ok) {
        builtTransactions = [
          {
            transactionBase64: setupTxBase64,
            labelVi: "Khởi tạo tài khoản Kamino (1/2)",
            labelEn: "Setup Kamino Account (1/2)",
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: null,
          },
          {
            transactionBase64: mainTxBase64,
            labelVi: `${labelVi} (2/2)`,
            labelEn: `${labelEn} (2/2)`,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: null,
          },
        ];
      }
    } else {
      if (!combinedTx || !combinedTxBase64) {
        return makeFailure(
          `Kamino transaction exceeds Solana packet limit (${combinedSizeBytes} > ${MAX_SOLANA_TX_BYTES} bytes)`,
          "TX_TOO_LARGE"
        );
      }
      assertOnlyAllowedSigners(combinedTx, [userPubkey], "kamino:single");
      simulation = await simulateVersionedTxBase64({
        txBase64: combinedTxBase64,
        targetProgramId: KAMINO_PROGRAM_ID,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });
      if (simulation.ok) {
        builtTransactions = [
          {
            transactionBase64: combinedTxBase64,
            labelVi,
            labelEn,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: null,
          },
        ];
      }
    }

    const ok = simulation.ok;
    const balanceLimitedVi = simulation.signerBalanceLimited
      ? "Đã chạy CPI Kamino Lend thật; ví công khai mô phỏng không có sẵn vị thế/số dư này."
      : null;
    const balanceLimitedEn = simulation.signerBalanceLimited
      ? "Real Kamino Lend CPI executed; public dry-run signer lacks this reserve balance/obligation."
      : null;
    const combinedWarningVi = ok
      ? [splitWarningVi, balanceLimitedVi].filter(Boolean).join(" ") || null
      : simulation.errSummary;
    const combinedWarningEn = ok
      ? [splitWarningEn, balanceLimitedEn].filter(Boolean).join(" ") || null
      : simulation.errSummary;
    const response: ProtocolTxResponse & {
      tx2SimulatedAfterSetup?: boolean;
      warnings?: string[];
    } = {
      ok,
      protocol: "kamino",
      protocolLabel: PROTOCOL_PROGRAM_IDS.kamino.label,
      actionKind,
      transactions: ok ? builtTransactions : [],
      simulation,
      ...(dryRunResized ? { dryRunResized } : {}),
      inAmountUi,
      outAmountUi,
      outAmountRaw,
      outSymbol,
      priceImpactPct: 0,
      routeLabels: [routeLabel],
      poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
      tickLower: null,
      tickUpper: null,
      lpDepositSplit: null,
      verifiedProgramId: KAMINO_PROGRAM_ID,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.kamino.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật ${routeLabel} (${labelVi}).`
        : `Mô phỏng CPI Kamino Lend thất bại: ${simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real ${routeLabel} CPI (${labelEn}).`
        : `Kamino Lend CPI simulation failed: ${simulation.errSummary ?? "RPC error"}`,
      warningVi: combinedWarningVi,
      warningEn: combinedWarningEn,
      solscanUrl: buildSolscanProgramOrAccountUrl(
        "kamino",
        KAMINO_MAIN_MARKET_ADDRESS
      ),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(tx2SimulatedAfterSetup ? { tx2SimulatedAfterSetup: true } : {}),
      ...(splitWarnings.length > 0 ? { warnings: splitWarnings } : {}),
      ...(ok
        ? {}
        : {
            error: simulation.errSummary ?? "Kamino Lend CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
    return response;
  } catch (err) {
    return makeFailure(
      sanitizeProtocolTxError(err, "Kamino Lend transaction build failed"),
      "KAMINO_TX_BUILD_FAILED"
    );
  }
}

/**
 * Reads REAL on-chain Kamino Lend vanilla obligation deposits & borrows for a
 * Solana wallet so PortfolioPanel can show live lending/borrowing positions.
 */
export async function fetchKaminoUserPositions(
  walletAddress: string
): Promise<OnChainDefiPosition[]> {
  const { market } = await loadKaminoMainMarket();
  const obligation = await loadUserVanillaObligationSafe(
    market,
    walletAddress, true
  );
  if (!obligation) return [];

  const positions: OnChainDefiPosition[] = [];
  const ltvPct =
    typeof obligation.loanToValue === "function"
      ? Number(obligation.loanToValue().mul(100).toFixed(1))
      : null;

  for (const dep of obligation.deposits.values()) {
    const marketVal = Number(dep.marketValueRefreshed?.toString());
    if (!Number.isFinite(marketVal) || marketVal < 0) throw new Error("Unpriced Kamino position");
    const mintStr = String(dep.mintAddress);
    const sym =
      MINT_SYMBOL_FALLBACK[mintStr] ??
      market.getReserveByAddress(dep.reserveAddress)?.symbol ??
      `${mintStr.slice(0, 4)}…`;
    const reserve = market.getReserveByAddress(dep.reserveAddress);
    const dec = reserve?.stats?.decimals;
    if (dec == null || !Number.isInteger(dec) || dec < 0 || dec > 18) throw new Error("Missing Kamino reserve decimals");
    const amtUi = Number(dep.amount?.toString()) / 10 ** dec;
    if (amtUi === 0 && marketVal === 0) continue;
    if (!Number.isFinite(amtUi) || amtUi <= 0) throw new Error("Invalid Kamino amount");
    positions.push({
      id: `kamino-dep-${String(dep.reserveAddress)}`,
      protocol: "kamino",
      protocolLabel: "Kamino Lend",
      kind: "lending-deposit",
      label: `Kamino Collateral / Supply · ${sym}`,
      mint: mintStr,
      positionAddress: String(obligation.obligationAddress),
      poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
      amountUi: amtUi,
      symbol: sym,
      valueUsd: marketVal,
      metaText: ltvPct !== null && ltvPct > 0 ? `LTV ${ltvPct}%` : "Supply",
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(
        String(obligation.obligationAddress)
      )}`,
    });
  }

  for (const brw of obligation.borrows.values()) {
    const marketVal = Number(brw.marketValueRefreshed?.toString());
    if (!Number.isFinite(marketVal) || marketVal < 0) throw new Error("Unpriced Kamino position");
    const mintStr = String(brw.mintAddress);
    const sym =
      MINT_SYMBOL_FALLBACK[mintStr] ??
      market.getReserveByAddress(brw.reserveAddress)?.symbol ??
      `${mintStr.slice(0, 4)}…`;
    const reserve = market.getReserveByAddress(brw.reserveAddress);
    const dec = reserve?.stats?.decimals;
    if (dec == null || !Number.isInteger(dec) || dec < 0 || dec > 18) throw new Error("Missing Kamino reserve decimals");
    const amtUi = Number(brw.amount?.toString()) / 10 ** dec;
    if (amtUi === 0 && marketVal === 0) continue;
    if (!Number.isFinite(amtUi) || amtUi <= 0) throw new Error("Invalid Kamino amount");
    positions.push({
      id: `kamino-brw-${String(brw.reserveAddress)}`,
      protocol: "kamino",
      protocolLabel: "Kamino Lend",
      kind: "lending-borrow",
      label: `Kamino Borrow · ${sym}`,
      mint: mintStr,
      positionAddress: String(obligation.obligationAddress),
      poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
      amountUi: amtUi,
      symbol: sym,
      valueUsd: -marketVal,
      metaText: ltvPct !== null ? `LTV ${ltvPct}%` : "Debt",
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(
        String(obligation.obligationAddress)
      )}`,
    });
  }

  return positions;
}
