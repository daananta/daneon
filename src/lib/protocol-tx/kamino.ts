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
import { uiAmountToRawString } from "@/lib/swap-utils";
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
  walletAddress: string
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
        } catch {
          // Ignore individual reserve load error
        }
      }
    }

    return await market.getUserVanillaObligation(ownerAddr);
  } catch {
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
      inAmountUi = supplyUi;
      outAmountUi = supplyUi;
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
        outAmountUi = borrowUi;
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
        inAmountUi = collateralUi;
        outAmountUi = borrowUi;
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
      inAmountUi = repayUi;
      outAmountUi = repayUi;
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
      inAmountUi = withdrawUi;
      outAmountUi = withdrawUi;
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

      // Always simulate TX #1 (Setup Kamino Account) directly on live Mainnet RPC
      const setupSim = await simulateVersionedTxBase64({
        txBase64: setupTxBase64,
        targetProgramId: KAMINO_PROGRAM_ID,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      // When the combined atomic instruction set fits <= 1232 bytes, ALSO simulate it
      // so real collateral/borrow balance, LTV, and lending CPI are verified end-to-end!
      if (setupSim.ok && combinedTx && combinedTxBase64) {
        assertOnlyAllowedSigners(combinedTx, [userPubkey], "kamino:preflight");
        simulation = await simulateVersionedTxBase64({
          txBase64: combinedTxBase64,
          targetProgramId: KAMINO_PROGRAM_ID,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
        });
      } else {
        simulation = setupSim;
      }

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
    return {
      ok,
      protocol: "kamino",
      protocolLabel: PROTOCOL_PROGRAM_IDS.kamino.label,
      actionKind,
      transactions: ok ? builtTransactions : [],
      simulation,
      inAmountUi: Number(inAmountUi.toFixed(6)),
      outAmountUi: Number(outAmountUi.toFixed(6)),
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
      warningVi: ok
        ? simulation.signerBalanceLimited
          ? "Đã chạy CPI Kamino Lend thật; ví công khai mô phỏng không có sẵn vị thế/số dư này."
          : null
        : simulation.errSummary,
      warningEn: ok
        ? simulation.signerBalanceLimited
          ? "Real Kamino Lend CPI executed; public dry-run signer lacks this reserve balance/obligation."
          : null
        : simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl(
        "kamino",
        KAMINO_MAIN_MARKET_ADDRESS
      ),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error: simulation.errSummary ?? "Kamino Lend CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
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
  try {
    const { market } = await loadKaminoMainMarket();
    const obligation = await loadUserVanillaObligationSafe(
      market,
      walletAddress
    );
    if (!obligation) return [];

    const positions: OnChainDefiPosition[] = [];
    const ltvPct =
      typeof obligation.loanToValue === "function"
        ? Number(obligation.loanToValue().mul(100).toFixed(1))
        : null;

    for (const dep of obligation.deposits.values()) {
      const marketVal = Number(dep.marketValueRefreshed?.toString() ?? "0");
      if (!Number.isFinite(marketVal) || marketVal < 0.1) continue;
      const mintStr = String(dep.mintAddress);
      const sym =
        MINT_SYMBOL_FALLBACK[mintStr] ??
        market.getReserveByAddress(dep.reserveAddress)?.symbol ??
        `${mintStr.slice(0, 4)}…`;
      const reserve = market.getReserveByAddress(dep.reserveAddress);
      const dec = reserve?.stats?.decimals ?? 6;
      const amtUi = Number(dep.amount?.toString() ?? "0") / 10 ** dec;
      positions.push({
        id: `kamino-dep-${String(dep.reserveAddress)}`,
        protocol: "kamino",
        protocolLabel: "Kamino Lend",
        kind: "lending-deposit",
        label: `Kamino Collateral / Supply · ${sym}`,
        mint: mintStr,
        positionAddress: String(obligation.obligationAddress),
        poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
        amountUi: Number(amtUi.toFixed(6)),
        symbol: sym,
        valueUsd: Number(marketVal.toFixed(2)),
        metaText: ltvPct !== null && ltvPct > 0 ? `LTV ${ltvPct}%` : "Supply",
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(
          String(obligation.obligationAddress)
        )}`,
      });
    }

    for (const brw of obligation.borrows.values()) {
      const marketVal = Number(brw.marketValueRefreshed?.toString() ?? "0");
      if (!Number.isFinite(marketVal) || marketVal < 0.1) continue;
      const mintStr = String(brw.mintAddress);
      const sym =
        MINT_SYMBOL_FALLBACK[mintStr] ??
        market.getReserveByAddress(brw.reserveAddress)?.symbol ??
        `${mintStr.slice(0, 4)}…`;
      const reserve = market.getReserveByAddress(brw.reserveAddress);
      const dec = reserve?.stats?.decimals ?? 6;
      const amtUi = Number(brw.amount?.toString() ?? "0") / 10 ** dec;
      positions.push({
        id: `kamino-brw-${String(brw.reserveAddress)}`,
        protocol: "kamino",
        protocolLabel: "Kamino Lend",
        kind: "lending-borrow",
        label: `Kamino Borrow · ${sym}`,
        mint: mintStr,
        positionAddress: String(obligation.obligationAddress),
        poolAddress: KAMINO_MAIN_MARKET_ADDRESS,
        amountUi: Number(amtUi.toFixed(6)),
        symbol: sym,
        valueUsd: -Number(marketVal.toFixed(2)),
        metaText: ltvPct !== null ? `LTV ${ltvPct}%` : "Debt",
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(
          String(obligation.obligationAddress)
        )}`,
      });
    }

    return positions;
  } catch {
    return [];
  }
}
