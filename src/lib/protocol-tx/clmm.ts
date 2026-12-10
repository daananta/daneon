import { createRequire } from "module";
import {
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { Percentage } from "@orca-so/common-sdk";
import * as orca from "@orca-so/whirlpools-sdk";
import {
  parseTokenAccountResp,
  PoolUtils,
  Raydium,
  TickUtil as RaydiumTickUtil,
  TxVersion,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import Decimal from "decimal.js";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import {
  buildProtocolDeepLink,
  computeClmmDepositPreview,
  formatClmmPoolSymbol,
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import {
  assertOnlyAllowedSigners,
  buildSolscanProgramOrAccountUrl,
  MSOL_MINT,
  PYUSD_MINT,
  resolveLiveSpotPriceUsd,
  resolveVerifiedDexPoolAddress,
  sanitizeProtocolTxError,
  simulateVersionedTxBase64,
  USD_PEGGED_MINTS,
  USDT_MINT,
  withFailoverConnection,
} from "./rpc";
import type {
  BuiltProtocolTransaction,
  OnChainDefiPosition,
  ProtocolTxRequest,
  ProtocolTxResponse,
} from "./types";

const nodeRequire = createRequire(import.meta.url);

// Lazy CJS loader for @meteora-ag/dlmm (avoids upstream ESM directory-import bug in index.mjs)
interface MeteoraDlmmModule {
  create: (
    conn: import("@solana/web3.js").Connection,
    pool: PublicKey
  ) => Promise<{
    lbPair: {
      binStep: number;
      tokenXMint: PublicKey;
      tokenYMint: PublicKey;
    };
    tokenX: { publicKey: PublicKey; decimal?: number; mint?: { decimals: number } };
    tokenY: { publicKey: PublicKey; decimal?: number; mint?: { decimals: number } };
    getActiveBin: () => Promise<{
      binId: number;
      price: string;
      pricePerToken: string;
      xAmount: BN;
      yAmount: BN;
    }>;
    initializePositionAndAddLiquidityByStrategy: (args: {
      positionPubKey: PublicKey;
      user: PublicKey;
      totalXAmount: BN;
      totalYAmount: BN;
      strategy: {
        maxBinId: number;
        minBinId: number;
        strategyType: number;
      };
      slippage?: number;
    }) => Promise<import("@solana/web3.js").Transaction>;
    removeLiquidity: (args: {
      position: PublicKey;
      user: PublicKey;
      fromBinId: number;
      toBinId: number;
      bps: BN;
      shouldClaimAndClose: boolean;
    }) => Promise<
      import("@solana/web3.js").Transaction | import("@solana/web3.js").Transaction[]
    >;
    getPositionsByUserAndLbPair: (
      user: PublicKey
    ) => Promise<{
      userPositions: Array<{
        publicKey: PublicKey;
        positionData: { lowerBinId: number; upperBinId: number };
      }>;
    }>;
  }>;
  StrategyType: { Spot: number };
  autoFillYByStrategy: (
    activeId: number,
    binStep: number,
    amountX: BN,
    amountXInActiveBin: BN,
    amountYInActiveBin: BN,
    minBinId: number,
    maxBinId: number,
    strategyType: number
  ) => BN;
  MAX_BINS_PER_POSITION: number;
}

function loadMeteoraDlmm(): MeteoraDlmmModule {
  return nodeRequire("@meteora-ag/dlmm") as MeteoraDlmmModule;
}

class ClmmCodedError extends Error {
  readonly code: string;
  readonly poolAddress: string | null;

  constructor(
    message: string,
    code: string,
    poolAddress: string | null = null
  ) {
    super(message);
    this.name = "ClmmCodedError";
    this.code = code;
    this.poolAddress = poolAddress;
  }
}

function makeClmmFailure(
  protocol: "orca" | "raydium" | "meteora",
  actionKind: "lp-deposit" | "lp-withdraw",
  req: ProtocolTxRequest,
  startedAt: number,
  error: string,
  code: string,
  poolAddress: string | null = null,
  sim?: ProtocolTxResponse["simulation"]
): ProtocolTxResponse {
  const programId = PROTOCOL_PROGRAM_IDS[protocol].programId;
  const protocolLabel = PROTOCOL_PROGRAM_IDS[protocol].label;
  const deepLink = buildProtocolDeepLink(protocol, {
    inputMint: req.inputMint,
    outputMint: req.outputMint,
    poolAddress,
    outputSymbol: req.outputSymbol,
  });
  return {
    ok: false,
    protocol,
    protocolLabel,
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
      targetProgramId: programId,
      targetProgramInvoked: false,
      rpcEndpointLabel: "solana-rpc",
    },
    inAmountUi: null,
    outAmountUi: null,
    outAmountRaw: null,
    outSymbol: req.outputSymbol || "LP",
    priceImpactPct: null,
    routeLabels: [],
    poolAddress,
    tickLower: null,
    tickUpper: null,
    lpDepositSplit: null,
    verifiedProgramId: programId,
    verifiedProgramName: protocolLabel,
    summaryVi: `Không thể build/mô phỏng lệnh ${protocolLabel}: ${error}`,
    summaryEn: `Failed to build/simulate ${protocolLabel} TX: ${error}`,
    warningVi: error,
    warningEn: error,
    solscanUrl: buildSolscanProgramOrAccountUrl(protocol, poolAddress),
    deepLinkUrl: deepLink.url,
    deepLinkLabel: deepLink.label,
    latencyMs: Math.max(1, Date.now() - startedAt),
    error,
    code,
  };
}

const KNOWN_CLMM_MINT_SYMBOLS: Readonly<Record<string, string>> = {
  [SOL_MINT]: "SOL",
  [USDC_MINT]: "USDC",
  [USDT_MINT]: "USDT",
  [JITOSOL_MINT]: "jitoSOL",
  [PYUSD_MINT]: "PYUSD",
  [MSOL_MINT]: "mSOL",
};

function cleanTokenSymbolPart(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw
    .trim()
    .replace(/\s+(?:LP|DLMM|CLMM)$/i, "")
    .trim();
  if (!cleaned) return fallback;
  return cleaned;
}

/**
 * Resolves the target CLMM pair (baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol)
 * cleanly from request fields without ever duplicating `/${quoteSymbol}` (e.g. `SOL/USDC LP`,
 * NEVER `SOL/USDC/USDC LP`).
 */
function resolveClmmPairMints(req: ProtocolTxRequest): {
  baseMint: string;
  quoteMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  pairSymbol: string;
} {
  const outMint = req.outputMint ?? SOL_MINT;
  const inMint = req.inputMint ?? USDC_MINT;
  const rawSymCleaned = cleanTokenSymbolPart(req.outputSymbol, "");

  let baseMint: string;
  let quoteMint: string;
  if (outMint === inMint) {
    baseMint = outMint === USDC_MINT ? SOL_MINT : outMint;
    quoteMint = USDC_MINT;
  } else {
    baseMint = USD_PEGGED_MINTS.has(outMint) ? inMint : outMint;
    quoteMint = baseMint === outMint ? inMint : outMint;
  }

  const slashParts = rawSymCleaned.includes("/")
    ? rawSymCleaned.split("/").map((p) => p.trim()).filter(Boolean)
    : [];
  const baseSymbol =
    slashParts[0] ||
    (rawSymCleaned && !rawSymCleaned.includes("/") ? rawSymCleaned : "") ||
    KNOWN_CLMM_MINT_SYMBOLS[baseMint] ||
    "SOL";
  const quoteSymbol =
    slashParts[1] || KNOWN_CLMM_MINT_SYMBOLS[quoteMint] || "USDC";
  const pairSymbol = formatClmmPoolSymbol(
    rawSymCleaned.includes("/") ? rawSymCleaned : baseSymbol,
    quoteSymbol
  );

  return { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol };
}

export function poolMatchesRequestedPair(
  poolMintA: string,
  poolMintB: string,
  reqMintA: string,
  reqMintB: string
): boolean {
  return (
    (poolMintA === reqMintA && poolMintB === reqMintB) ||
    (poolMintA === reqMintB && poolMintB === reqMintA)
  );
}

/**
 * Pure USD price resolver for CLMM/DLMM tokenA (or Meteora tokenX):
 * - If tokenA/X is USD-pegged, its spot price is $1.
 * - ONLY treat on-chain `poolSpotPrice` (tokenB per tokenA) as USD when tokenB/Y
 *   is USD-pegged (`USD_PEGGED_MINTS`). For non-USD pairs like `SOL/jitoSOL`
 *   (where `poolSpotPrice ≈ 0.80` jitoSOL/SOL), NEVER treat `poolSpotPrice` as USD —
 *   use `livePriceAUsd` instead so deposits are never ~176x over-sized!
 */
export function computeClmmDepositTokenASpotUsd(params: {
  mintA: string;
  mintB: string;
  poolSpotPrice: number;
  livePriceAUsd?: number | null;
}): number {
  const isAUsd = USD_PEGGED_MINTS.has(params.mintA);
  const isBUsd = USD_PEGGED_MINTS.has(params.mintB);
  if (isAUsd) return 1;
  if (
    isBUsd &&
    Number.isFinite(params.poolSpotPrice) &&
    params.poolSpotPrice > 0
  ) {
    return params.poolSpotPrice;
  }
  if (
    typeof params.livePriceAUsd === "number" &&
    Number.isFinite(params.livePriceAUsd) &&
    params.livePriceAUsd > 0
  ) {
    return params.livePriceAUsd;
  }
  return 0;
}

/**
 * Computes the deposit capital fraction allocated to pool tokenA/X.
 * For inverted stable-base pools (`isAUsd && !isBUsd`, e.g. `USDC/SOL`),
 * tokenA/X is the stable quote asset and tokenB/Y is the volatile base asset,
 * so tokenA/X receives the quote weight (`1 - baseWeight`) rather than `baseWeight`.
 */
export function computeClmmTokenADepositWeight(params: {
  mintA: string;
  mintB: string;
  lowerPct: number;
  upperPct: number;
}): {
  isInvertedStableBase: boolean;
  baseWeight: number;
  tokenAWeight: number;
} {
  const isAUsd = USD_PEGGED_MINTS.has(params.mintA);
  const isBUsd = USD_PEGGED_MINTS.has(params.mintB);
  const isInvertedStableBase = isAUsd && !isBUsd;
  const baseWeight = computeClmmBaseWeight(params.lowerPct, params.upperPct);
  const tokenAWeight = isInvertedStableBase ? 1 - baseWeight : baseWeight;
  return { isInvertedStableBase, baseWeight, tokenAWeight };
}

async function resolveClmmTokenASpotUsd(params: {
  mintA: string;
  mintB: string;
  poolSpotPrice: number;
}): Promise<number> {
  const direct = computeClmmDepositTokenASpotUsd(params);
  if (direct > 0) return direct;
  const livePriceAUsd = await resolveLiveSpotPriceUsd(params.mintA);
  return computeClmmDepositTokenASpotUsd({
    ...params,
    livePriceAUsd,
  });
}

/**
 * Builds & simulates a REAL Orca Whirlpool V0 `VersionedTransaction`
 * (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`).
 */
export async function buildOrcaProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.orca.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippageBps = Math.max(100, Math.min(2_500, req.slippageBps ?? 150));

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "orca",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Orca Whirlpool pool found for ${pairSymbol}`
        );
      }

      const readonlyWallet = {
        publicKey: userPubkey,
        signTransaction: async <T,>(t: T) => t,
        signAllTransactions: async <T,>(ts: T[]) => ts,
      };
      // Use `withSeed` for native WSOL wrapping + idempotent ATA creation so native-SOL
      // pools NEVER allocate an unsigned server-side ephemeral WSOL temp Keypair!
      const ctx = orca.WhirlpoolContext.from(
        connection,
        readonlyWallet,
        undefined,
        undefined,
        {
          accountResolverOptions: {
            createWrappedSolAccountMethod: "withSeed",
            allowPDAOwnerAddress: false,
            createAtaMethod: "createIdempotent",
          },
        }
      );
      const client = orca.buildWhirlpoolClient(ctx);

      if (actionKind === "lp-withdraw") {
        if (!req.positionAddress && !req.positionMint) {
          throw new Error(
            "positionAddress or positionMint is required to withdraw an Orca Whirlpool position"
          );
        }
        const posPda = req.positionAddress
          ? new PublicKey(req.positionAddress)
          : orca.PDAUtil.getPosition(
              orca.ORCA_WHIRLPOOL_PROGRAM_ID,
              new PublicKey(req.positionMint!)
            ).publicKey;
        const pool = await client.getPool(new PublicKey(poolAddr));
        const closeBuilders = await pool.closePosition(
          posPda,
          Percentage.fromFraction(slippageBps, 10_000),
          userPubkey,
          userPubkey,
          userPubkey
        );
        if (!Array.isArray(closeBuilders) || closeBuilders.length === 0) {
          throw new Error(
            "Orca closePosition returned no withdraw/close instructions"
          );
        }

        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("processed");
        const positionMintStr = req.positionMint ?? posPda.toBase58();
        const compiledTxs: BuiltProtocolTransaction[] = [];

        for (let i = 0; i < closeBuilders.length; i += 1) {
          const payload = await closeBuilders[i].compressIx(false);
          const v0 = new VersionedTransaction(
            new TransactionMessage({
              payerKey: userPubkey,
              recentBlockhash: blockhash,
              instructions: payload.instructions,
            }).compileToV0Message()
          );
          assertOnlyAllowedSigners(
            v0,
            [userPubkey],
            `orca:lp-withdraw:tx${i + 1}`
          );
          const txBase64 = Buffer.from(v0.serialize()).toString("base64");
          const stepSuffix =
            closeBuilders.length > 1
              ? ` (${i + 1}/${closeBuilders.length})`
              : "";
          compiledTxs.push({
            transactionBase64: txBase64,
            labelVi: `Rút & đóng vị thế LP Orca Whirlpool${stepSuffix}`,
            labelEn: `Withdraw & close Orca Whirlpool LP position${stepSuffix}`,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: positionMintStr,
          });
        }

        const simulation = await simulateVersionedTxBase64({
          txBase64: compiledTxs[0].transactionBase64,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
        });
        return {
          poolAddr,
          compiledTxs,
          simulation,
          tickLower: null as number | null,
          tickUpper: null as number | null,
          baseAmountUi: 0,
          quoteUsd: 0,
          spotPrice: 0,
          previewSpotUsd: 0,
          positionMintStr,
          requiredClientSigners: [] as string[],
        };
      }

      // Open Position + Increase Liquidity (Token-2022 position NFT)
      let pool = await client.getPool(new PublicKey(poolAddr));
      let tokenA = pool.getTokenAInfo();
      let tokenB = pool.getTokenBInfo();
      let tokenAMintStr = tokenA.mint.toBase58();
      let tokenBMintStr = tokenB.mint.toBase58();
      if (!poolMatchesRequestedPair(tokenAMintStr, tokenBMintStr, baseMint, quoteMint)) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "orca",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            pool = await client.getPool(new PublicKey(poolAddr));
            tokenA = pool.getTokenAInfo();
            tokenB = pool.getTokenBInfo();
            tokenAMintStr = tokenA.mint.toBase58();
            tokenBMintStr = tokenB.mint.toBase58();
          }
        }
        if (!poolMatchesRequestedPair(tokenAMintStr, tokenBMintStr, baseMint, quoteMint)) {
          throw new ClmmCodedError(
            `Orca Whirlpool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }
      const data = pool.getData();
      const { isInvertedStableBase, tokenAWeight } =
        computeClmmTokenADepositWeight({
          mintA: tokenAMintStr,
          mintB: tokenBMintStr,
          lowerPct,
          upperPct,
        });
      const spotPriceDec = orca.PriceMath.sqrtPriceX64ToPrice(
        data.sqrtPrice,
        tokenA.decimals,
        tokenB.decimals
      );
      const spotPrice = spotPriceDec.toNumber();
      const lowerPriceDec = isInvertedStableBase
        ? spotPriceDec.div(1 + upperPct / 100)
        : spotPriceDec.mul(Math.max(0.05, 1 - lowerPct / 100));
      const upperPriceDec = isInvertedStableBase
        ? spotPriceDec.div(Math.max(0.05, 1 - lowerPct / 100))
        : spotPriceDec.mul(1 + upperPct / 100);
      const tickLower = orca.TickUtil.getInitializableTickIndex(
        orca.PriceMath.priceToTickIndex(
          lowerPriceDec,
          tokenA.decimals,
          tokenB.decimals
        ),
        data.tickSpacing
      );
      const tickUpper = orca.TickUtil.getInitializableTickIndex(
        orca.PriceMath.priceToTickIndex(
          upperPriceDec,
          tokenA.decimals,
          tokenB.decimals
        ),
        data.tickSpacing
      );
      if (tickLower >= tickUpper) {
        throw new Error("Computed Orca tick range is invalid (tickLower >= tickUpper)");
      }

      // Verify tick arrays are initialized on-chain before building openPosition
      const taLower = orca.PDAUtil.getTickArrayFromTickIndex(
        tickLower,
        data.tickSpacing,
        pool.getAddress(),
        orca.ORCA_WHIRLPOOL_PROGRAM_ID
      ).publicKey;
      const taUpper = orca.PDAUtil.getTickArrayFromTickIndex(
        tickUpper,
        data.tickSpacing,
        pool.getAddress(),
        orca.ORCA_WHIRLPOOL_PROGRAM_ID
      ).publicKey;
      const [taLowerInfo, taUpperInfo] = await connection.getMultipleAccountsInfo(
        [taLower, taUpper],
        "processed"
      );
      if (!taLowerInfo || !taUpperInfo) {
        throw new Error(
          `Orca tick array not initialized for range [-${lowerPct}%, +${upperPct}%] (ticks ${tickLower}..${tickUpper})`
        );
      }

      const amountUsd = req.amountUsd ?? 500;
      const tokenASpotUsd = await resolveClmmTokenASpotUsd({
        mintA: tokenAMintStr,
        mintB: tokenBMintStr,
        poolSpotPrice: spotPrice,
      });
      const desiredTokenAUsd = amountUsd * tokenAWeight;
      const hasExplicitTokenAUi =
        typeof req.inputAmountUi === "number" &&
        Number.isFinite(req.inputAmountUi) &&
        req.inputAmountUi > 0 &&
        req.inputMint === tokenAMintStr;
      let desiredTokenAUi: number;
      if (hasExplicitTokenAUi) {
        desiredTokenAUi = req.inputAmountUi!;
      } else {
        if (!Number.isFinite(tokenASpotUsd) || tokenASpotUsd <= 0) {
          throw new ClmmCodedError(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE",
            poolAddr
          );
        }
        desiredTokenAUi = desiredTokenAUsd / tokenASpotUsd;
      }

      // In dryRunMode cap size slightly if huge so Binance Vault dry-run doesn't exceed token balance while preserving exact CPI
      const effectiveTokenAUi = req.dryRunMode
        ? Math.min(Math.max(0.02, desiredTokenAUi), 50)
        : Math.max(0.0001, desiredTokenAUi);
      const inputTokenAmount = new BN(
        Math.max(1, Math.round(effectiveTokenAUi * 10 ** tokenA.decimals)).toString()
      );

      const tokenExtensionCtx =
        await orca.TokenExtensionUtil.buildTokenExtensionContext(
          ctx.fetcher,
          data
        );
      const quote = orca.increaseLiquidityQuoteByInputTokenWithParams({
        tokenMintA: tokenA.mint,
        tokenMintB: tokenB.mint,
        sqrtPrice: data.sqrtPrice,
        tickCurrentIndex: data.tickCurrentIndex,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        inputTokenMint: tokenA.mint,
        inputTokenAmount,
        slippageTolerance: Percentage.fromFraction(slippageBps, 10_000),
        tokenExtensionCtx,
      });

      const sqrtSlippageBps = Math.max(200, slippageBps);
      const liqInput = {
        liquidityAmount: quote.liquidityAmount,
        tokenMaxA: quote.tokenMaxA,
        tokenMaxB: quote.tokenMaxB,
        minSqrtPrice: data.sqrtPrice
          .muln(Math.max(5_000, 10_000 - sqrtSlippageBps))
          .divn(10_000),
        maxSqrtPrice: data.sqrtPrice
          .muln(10_000 + sqrtSlippageBps)
          .divn(10_000),
      };

      const clientPositionMint = req.positionMint
        ? new PublicKey(req.positionMint)
        : undefined;
      const { positionMint, tx: txBuilder } = await pool.openPosition(
        tickLower,
        tickUpper,
        liqInput,
        userPubkey,
        userPubkey,
        clientPositionMint,
        TOKEN_2022_PROGRAM_ID
      );

      const payload = await txBuilder.compressIx(false);
      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("processed");
      const v0 = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: payload.instructions,
        }).compileToV0Message()
      );
      const allowedSigners = clientPositionMint
        ? [userPubkey, clientPositionMint]
        : [userPubkey, positionMint];
      assertOnlyAllowedSigners(v0, allowedSigners, "orca:lp-deposit");

      // If server generated the disposable one-time positionMint (client didn't pass one), partial-sign ONLY with that disposable NFT mint
      const extraSigners = payload.signers.filter(
        (s) => !s.publicKey.equals(userPubkey)
      );
      if (!clientPositionMint && extraSigners.length > 0) {
        v0.sign(extraSigners);
      }

      const txBase64 = Buffer.from(v0.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const requiredClientSigners = clientPositionMint
        ? [clientPositionMint.toBase58()]
        : [];
      const positionMintStr = positionMint.toBase58();
      const compiledTxs: BuiltProtocolTransaction[] = [
        {
          transactionBase64: txBase64,
          labelVi: `Mở vị thế & nạp LP Orca Whirlpool (${pairSymbol}, ticks ${tickLower}..${tickUpper})`,
          labelEn: `Open & deposit Orca Whirlpool LP (${pairSymbol}, ticks ${tickLower}..${tickUpper})`,
          lastValidBlockHeight,
          requiredClientSigners,
          positionMint: positionMintStr,
        },
      ];

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : tokenASpotUsd > 0
            ? tokenASpotUsd
            : spotPrice;

      return {
        poolAddr,
        compiledTxs,
        simulation,
        tickLower,
        tickUpper,
        baseAmountUi: isInvertedStableBase
          ? Number(quote.tokenEstB.toString()) / 10 ** tokenB.decimals
          : Number(quote.tokenEstA.toString()) / 10 ** tokenA.decimals,
        quoteUsd: isInvertedStableBase
          ? Number(quote.tokenEstA.toString()) / 10 ** tokenA.decimals
          : Number(quote.tokenEstB.toString()) / 10 ** tokenB.decimals,
        spotPrice,
        previewSpotUsd,
        positionMintStr,
        requiredClientSigners,
      };
    });

    const ok = built.simulation.ok;
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            req.rangePct ?? lowerPct,
            baseSymbol,
            {
              lowerRangePct: lowerPct,
              upperRangePct: upperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.orca.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("orca", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });

    return {
      ok,
      protocol: "orca",
      protocolLabel: PROTOCOL_PROGRAM_IDS.orca.label,
      actionKind,
      transactions: ok ? built.compiledTxs : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "LP"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Orca Whirlpool (closePosition)"
          : "Orca Whirlpool (openPosition + increaseLiquidityV2)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.tickLower,
      tickUpper: built.tickUpper,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.orca.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Orca Whirlpool (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Orca Whirlpool thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Orca Whirlpool CPI (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Orca Whirlpool CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? null : built.simulation.errSummary,
      warningEn: ok ? null : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("orca", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error: built.simulation.errSummary ?? "Orca CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "orca",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "orca",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Orca Whirlpool transaction build failed"),
      "ORCA_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Builds & simulates a REAL Raydium CLMM V0 `VersionedTransaction`
 * (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`).
 */
export async function buildRaydiumProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.raydium.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippageBps = Math.max(100, Math.min(2_500, req.slippageBps ?? 150));

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "raydium",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Raydium CLMM pool found for ${pairSymbol}`
        );
      }

      const raydium = await Raydium.load({
        owner: userPubkey,
        connection,
        cluster: "mainnet",
        disableFeatureCheck: true,
        disableLoadToken: true,
        blockhashCommitment: "processed",
      });
      let poolData = await raydium.clmm.getPoolInfoFromRpc(poolAddr);
      let { poolInfo, poolKeys } = poolData;
      if (
        !poolMatchesRequestedPair(
          poolInfo.mintA.address,
          poolInfo.mintB.address,
          baseMint,
          quoteMint
        )
      ) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "raydium",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            poolData = await raydium.clmm.getPoolInfoFromRpc(poolAddr);
            poolInfo = poolData.poolInfo;
            poolKeys = poolData.poolKeys;
          }
        }
        if (
          !poolMatchesRequestedPair(
            poolInfo.mintA.address,
            poolInfo.mintB.address,
            baseMint,
            quoteMint
          )
        ) {
          throw new ClmmCodedError(
            `Raydium CLMM pool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }

      // Pre-populate exact mintA & mintB ATAs via non-indexed `getMultipleAccountsInfo`
      // to avoid `getTokenAccountsByOwner` 403 restrictions AND prevent Raydium SDK from
      // opening leaked server-side `onAccountChange` WebSocket listeners.
      if (actionKind === "lp-deposit") {
        const mintAPk = new PublicKey(poolInfo.mintA.address);
        const mintBPk = new PublicKey(poolInfo.mintB.address);
        const progA = new PublicKey(poolInfo.mintA.programId);
        const progB = new PublicKey(poolInfo.mintB.programId);
        const ataA = getAssociatedTokenAddressSync(mintAPk, userPubkey, false, progA);
        const ataB = getAssociatedTokenAddressSync(mintBPk, userPubkey, false, progB);
        const [solInfo, ataAInfo, ataBInfo] = await connection.getMultipleAccountsInfo(
          [userPubkey, ataA, ataB],
          "processed"
        );
        const rawTokenList: Array<{
          pubkey: PublicKey;
          account: NonNullable<typeof ataAInfo>;
        }> = [];
        if (ataAInfo) rawTokenList.push({ pubkey: ataA, account: ataAInfo });
        if (ataBInfo) rawTokenList.push({ pubkey: ataB, account: ataBInfo });
        const parsedAccounts = parseTokenAccountResp({
          owner: userPubkey,
          solAccountResp: solInfo,
          tokenAccountResp: { context: { slot: 0 }, value: rawTokenList },
        });
        raydium.account.updateTokenAccount(parsedAccounts);
      }

      if (actionKind === "lp-withdraw") {
        const ownerPositions = await raydium.clmm.getOwnerPositionInfo({
          programId: new PublicKey(programId),
        });
        const targetPos = ownerPositions.find(
          (p) =>
            (req.positionMint && p.nftMint.toBase58() === req.positionMint) ||
            p.poolId.toBase58() === poolAddr
        );
        if (!targetPos) {
          throw new Error(
            "No open Raydium CLMM position found in connected wallet for this pool"
          );
        }
        const withdrawEpochInfo = await connection.getEpochInfo("processed");
        const withdrawAmounts = await PoolUtils.getAmountsFromLiquidity({
          epochInfo: withdrawEpochInfo,
          poolInfo,
          tickLower: targetPos.tickLower,
          tickUpper: targetPos.tickUpper,
          liquidity: targetPos.liquidity,
          slippage: slippageBps / 10_000,
          add: false,
        });
        const minFactorBps = new BN(Math.max(0, 10_000 - slippageBps));
        const amountMinA = withdrawAmounts.amountA.amount
          .mul(minFactorBps)
          .div(new BN(10_000));
        const amountMinB = withdrawAmounts.amountB.amount
          .mul(minFactorBps)
          .div(new BN(10_000));
        const buildData = await raydium.clmm.decreaseLiquidity({
          poolInfo,
          poolKeys,
          ownerPosition: targetPos,
          ownerInfo: { useSOLBalance: true, closePosition: true },
          liquidity: targetPos.liquidity,
          amountMinA,
          amountMinB,
          txVersion: TxVersion.V0,
        });
        const { transaction } = buildData;
        assertOnlyAllowedSigners(transaction, [userPubkey], "raydium:lp-withdraw");
        const maybeWithdrawLvh = (
          buildData as { lastValidBlockHeight?: unknown }
        ).lastValidBlockHeight;
        const lastValidBlockHeight =
          typeof maybeWithdrawLvh === "number" &&
          Number.isFinite(maybeWithdrawLvh) &&
          maybeWithdrawLvh > 0
            ? maybeWithdrawLvh
            : (await connection.getLatestBlockhash("confirmed"))
                .lastValidBlockHeight;
        const txBase64 = Buffer.from(transaction.serialize()).toString("base64");
        const simulation = await simulateVersionedTxBase64({
          txBase64,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
        });
        return {
          poolAddr,
          txBase64,
          lastValidBlockHeight,
          simulation,
          tickLower: targetPos.tickLower,
          tickUpper: targetPos.tickUpper,
          spotPrice: Number(poolInfo.price),
          previewSpotUsd: 0,
          baseAmountUi: 0,
          positionMintStr: targetPos.nftMint.toBase58(),
          requiredClientSigners: [] as string[],
        };
      }

      const mintAStr = poolInfo.mintA.address;
      const mintBStr = poolInfo.mintB.address;
      const { isInvertedStableBase, tokenAWeight } =
        computeClmmTokenADepositWeight({
          mintA: mintAStr,
          mintB: mintBStr,
          lowerPct,
          upperPct,
        });
      const currentPrice = new Decimal(poolInfo.price);
      const spotPrice = currentPrice.toNumber();
      const lowerPriceDec = isInvertedStableBase
        ? currentPrice.div(1 + upperPct / 100)
        : currentPrice.mul(Math.max(0.05, 1 - lowerPct / 100));
      const upperPriceDec = isInvertedStableBase
        ? currentPrice.div(Math.max(0.05, 1 - lowerPct / 100))
        : currentPrice.mul(1 + upperPct / 100);
      const { tick: rawLowerTick } = RaydiumTickUtil.getPriceAndTick({
        price: lowerPriceDec,
        mintADecimals: poolInfo.mintA.decimals,
        mintBDecimals: poolInfo.mintB.decimals,
        zeroForOne: true,
        tickSpacing: poolInfo.config.tickSpacing,
      });
      const { tick: rawUpperTick } = RaydiumTickUtil.getPriceAndTick({
        price: upperPriceDec,
        mintADecimals: poolInfo.mintA.decimals,
        mintBDecimals: poolInfo.mintB.decimals,
        zeroForOne: true,
        tickSpacing: poolInfo.config.tickSpacing,
      });
      const tickLower = Math.min(rawLowerTick, rawUpperTick);
      const tickUpper = Math.max(rawLowerTick, rawUpperTick);

      const amountUsd = req.amountUsd ?? 500;
      const mintASpotUsd = await resolveClmmTokenASpotUsd({
        mintA: mintAStr,
        mintB: mintBStr,
        poolSpotPrice: spotPrice,
      });
      const hasExplicitMintAUi =
        typeof req.inputAmountUi === "number" &&
        Number.isFinite(req.inputAmountUi) &&
        req.inputAmountUi > 0 &&
        req.inputMint === mintAStr;
      let desiredMintAUi: number;
      if (hasExplicitMintAUi) {
        desiredMintAUi = req.inputAmountUi!;
      } else {
        if (!Number.isFinite(mintASpotUsd) || mintASpotUsd <= 0) {
          throw new ClmmCodedError(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE",
            poolAddr
          );
        }
        desiredMintAUi = (amountUsd * tokenAWeight) / mintASpotUsd;
      }
      const effectiveMintAUi = req.dryRunMode
        ? Math.min(Math.max(0.02, desiredMintAUi), 50)
        : Math.max(0.0001, desiredMintAUi);

      const baseAmount = new BN(
        Math.max(1, Math.round(effectiveMintAUi * 10 ** poolInfo.mintA.decimals)).toString()
      );
      const epochInfo = await connection.getEpochInfo("processed");
      const liqQuote = await PoolUtils.getLiquidityAmountOutFromAmountIn({
        poolInfo,
        slippage: slippageBps / 10_000,
        inputA: true,
        tickUpper,
        tickLower,
        amount: baseAmount,
        add: true,
        amountHasFee: true,
        epochInfo,
      });
      // Raydium SDK's amountSlippageB applies (1 - slippage); compute exact upper bound with +(slippageBps + 200bps buffer)
      const upperSlippageMult = 10_000 + Math.max(300, slippageBps);
      const otherAmountMax = BN.max(
        liqQuote.amountB.amount,
        liqQuote.amountSlippageB.amount
      )
        .muln(upperSlippageMult)
        .divn(10_000);

      const clientPositionMint = req.positionMint
        ? new PublicKey(req.positionMint)
        : undefined;

      // Support client-generated ephemeral `positionMint` via `getEphemeralSigners`
      // so ZERO server-side keypair is generated or signed when client provides positionMint!
      const buildData = await raydium.clmm.openPositionFromBase({
        poolInfo,
        poolKeys,
        tickUpper,
        tickLower,
        base: "MintA",
        ownerInfo: { useSOLBalance: true },
        baseAmount,
        otherAmountMax,
        txVersion: TxVersion.V0,
        nft2022: true,
        ...(clientPositionMint
          ? { getEphemeralSigners: async () => [clientPositionMint] }
          : {}),
      });
      const { transaction, extInfo, signers } = buildData;
      const maybeDepositLvh = (buildData as { lastValidBlockHeight?: unknown })
        .lastValidBlockHeight;
      const lastValidBlockHeight =
        typeof maybeDepositLvh === "number" &&
        Number.isFinite(maybeDepositLvh) &&
        maybeDepositLvh > 0
          ? maybeDepositLvh
          : (await connection.getLatestBlockhash("confirmed"))
              .lastValidBlockHeight;

      const resolvedNftMint = clientPositionMint ?? extInfo?.nftMint ?? null;
      const allowedSigners = resolvedNftMint
        ? [userPubkey, resolvedNftMint]
        : [userPubkey];
      assertOnlyAllowedSigners(transaction, allowedSigners, "raydium:lp-deposit");

      // Sign ONLY disposable server-generated nftMint when client did NOT supply `positionMint`
      const ephemeralSigners = (signers ?? []).filter(
        (s) => !s.publicKey.equals(userPubkey)
      );
      if (!clientPositionMint && ephemeralSigners.length > 0) {
        transaction.sign(ephemeralSigners);
      }

      const txBase64 = Buffer.from(transaction.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : mintASpotUsd > 0
            ? mintASpotUsd
            : spotPrice;

      return {
        poolAddr,
        txBase64,
        lastValidBlockHeight,
        simulation,
        tickLower,
        tickUpper,
        spotPrice,
        previewSpotUsd,
        baseAmountUi: isInvertedStableBase
          ? Number(liqQuote.amountB.amount.toString()) / 10 ** poolInfo.mintB.decimals
          : effectiveMintAUi,
        positionMintStr: resolvedNftMint?.toBase58() ?? null,
        requiredClientSigners: clientPositionMint
          ? [clientPositionMint.toBase58()]
          : [],
      };
    });

    const ok = built.simulation.ok;
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            req.rangePct ?? lowerPct,
            baseSymbol,
            {
              lowerRangePct: lowerPct,
              upperRangePct: upperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.raydium.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("raydium", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });

    return {
      ok,
      protocol: "raydium",
      protocolLabel: PROTOCOL_PROGRAM_IDS.raydium.label,
      actionKind,
      transactions: ok
        ? [
            {
              transactionBase64: built.txBase64,
              labelVi:
                actionKind === "lp-withdraw"
                  ? `Rút & đóng vị thế LP Raydium CLMM`
                  : `Mở vị thế & nạp LP Raydium CLMM (${pairSymbol}, ticks ${built.tickLower}..${built.tickUpper})`,
              labelEn:
                actionKind === "lp-withdraw"
                  ? `Withdraw & close Raydium CLMM LP position`
                  : `Open & deposit Raydium CLMM LP (${pairSymbol}, ticks ${built.tickLower}..${built.tickUpper})`,
              lastValidBlockHeight: built.lastValidBlockHeight,
              requiredClientSigners: built.requiredClientSigners,
              positionMint: built.positionMintStr,
            },
          ]
        : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "LP"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Raydium CLMM (decreaseLiquidity)"
          : "Raydium CLMM (openPositionFromBase)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.tickLower,
      tickUpper: built.tickUpper,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.raydium.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Raydium CLMM (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Raydium CLMM thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Raydium CLMM CPI (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Raydium CLMM CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? null : built.simulation.errSummary,
      warningEn: ok ? null : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("raydium", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error:
              built.simulation.errSummary ?? "Raydium CLMM CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "raydium",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "raydium",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Raydium CLMM transaction build failed"),
      "RAYDIUM_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Builds & simulates a REAL Meteora DLMM V0 `VersionedTransaction`
 * (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`).
 */
export async function buildMeteoraProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.meteora.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const DLMM = loadMeteoraDlmm();
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippagePct = Math.max(1, Math.min(25, (req.slippageBps ?? 150) / 100));

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "meteora",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Meteora DLMM pool found for ${pairSymbol}`
        );
      }

      let dlmmPool = await DLMM.create(connection, new PublicKey(poolAddr));
      if (
        !poolMatchesRequestedPair(
          dlmmPool.lbPair.tokenXMint.toBase58(),
          dlmmPool.lbPair.tokenYMint.toBase58(),
          baseMint,
          quoteMint
        )
      ) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "meteora",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            dlmmPool = await DLMM.create(connection, new PublicKey(poolAddr));
          }
        }
        if (
          !poolMatchesRequestedPair(
            dlmmPool.lbPair.tokenXMint.toBase58(),
            dlmmPool.lbPair.tokenYMint.toBase58(),
            baseMint,
            quoteMint
          )
        ) {
          throw new ClmmCodedError(
            `Meteora DLMM pool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }
      const activeBin = await dlmmPool.getActiveBin();
      const spotPrice = Number(activeBin.pricePerToken) || Number(activeBin.price) || 0;

      if (actionKind === "lp-withdraw") {
        const { userPositions } = await dlmmPool.getPositionsByUserAndLbPair(
          userPubkey
        );
        const target =
          (req.positionAddress
            ? userPositions.find(
                (p) => p.publicKey.toBase58() === req.positionAddress
              )
            : userPositions[0]) ?? null;
        if (!target) {
          throw new Error(
            "No open Meteora DLMM position found in connected wallet for this pool"
          );
        }
        const removeResult = await dlmmPool.removeLiquidity({
          position: target.publicKey,
          user: userPubkey,
          fromBinId: target.positionData.lowerBinId,
          toBinId: target.positionData.upperBinId,
          bps: new BN(10_000),
          shouldClaimAndClose: true,
        });
        const removeTxs = Array.isArray(removeResult)
          ? removeResult
          : [removeResult];
        if (removeTxs.length === 0) {
          throw new Error(
            "Meteora removeLiquidity returned no withdraw/close transactions"
          );
        }

        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("processed");
        const positionPubkeyStr = target.publicKey.toBase58();
        const compiledTxs: BuiltProtocolTransaction[] = [];

        for (let i = 0; i < removeTxs.length; i += 1) {
          const v0 = new VersionedTransaction(
            new TransactionMessage({
              payerKey: userPubkey,
              recentBlockhash: blockhash,
              instructions: removeTxs[i].instructions,
            }).compileToV0Message()
          );
          assertOnlyAllowedSigners(
            v0,
            [userPubkey],
            `meteora:lp-withdraw:tx${i + 1}`
          );
          const txBase64 = Buffer.from(v0.serialize()).toString("base64");
          const stepSuffix =
            removeTxs.length > 1 ? ` (${i + 1}/${removeTxs.length})` : "";
          compiledTxs.push({
            transactionBase64: txBase64,
            labelVi: `Rút & đóng vị thế Meteora DLMM${stepSuffix}`,
            labelEn: `Withdraw & close Meteora DLMM position${stepSuffix}`,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: positionPubkeyStr,
          });
        }

        const simulation = await simulateVersionedTxBase64({
          txBase64: compiledTxs[0].transactionBase64,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
        });
        return {
          poolAddr,
          compiledTxs,
          simulation,
          minBinId: target.positionData.lowerBinId,
          maxBinId: target.positionData.upperBinId,
          spotPrice,
          previewSpotUsd: 0,
          baseAmountUi: 0,
          positionPubkeyStr,
          requiredClientSigners: [] as string[],
        };
      }

      const tokenXMintStr = dlmmPool.lbPair.tokenXMint.toBase58();
      const tokenYMintStr = dlmmPool.lbPair.tokenYMint.toBase58();
      const { isInvertedStableBase, tokenAWeight: tokenXWeight } =
        computeClmmTokenADepositWeight({
          mintA: tokenXMintStr,
          mintB: tokenYMintStr,
          lowerPct,
          upperPct,
        });

      // Compute bin range from lowerPct/upperPct & binStep, capped to single-TX Meteora bin limit (<= 69 bins)
      const binStep = Math.max(1, dlmmPool.lbPair.binStep);
      const stepFactor = Math.log(1 + binStep / 10_000);
      const rawLowerBins = Math.max(
        2,
        Math.round(
          (isInvertedStableBase
            ? Math.log(1 + upperPct / 100)
            : Math.abs(Math.log(Math.max(0.05, 1 - lowerPct / 100)))) /
            stepFactor
        )
      );
      const rawUpperBins = Math.max(
        2,
        Math.round(
          (isInvertedStableBase
            ? Math.abs(Math.log(Math.max(0.05, 1 - lowerPct / 100)))
            : Math.log(1 + upperPct / 100)) / stepFactor
        )
      );
      const maxSpan = Math.min(60, (DLMM.MAX_BINS_PER_POSITION || 69) - 2);
      const totalSpan = rawLowerBins + rawUpperBins;
      const scale = totalSpan > maxSpan ? maxSpan / totalSpan : 1;
      const lowerBins = Math.max(2, Math.floor(rawLowerBins * scale));
      const upperBins = Math.max(2, Math.floor(rawUpperBins * scale));
      const minBinId = activeBin.binId - lowerBins;
      const maxBinId = activeBin.binId + upperBins;

      const tokenXDecimals =
        dlmmPool.tokenX.mint?.decimals ?? dlmmPool.tokenX.decimal ?? 9;
      const tokenYDecimals =
        dlmmPool.tokenY.mint?.decimals ?? dlmmPool.tokenY.decimal ?? 9;
      const amountUsd = req.amountUsd ?? 500;
      const tokenXSpotUsd = await resolveClmmTokenASpotUsd({
        mintA: tokenXMintStr,
        mintB: tokenYMintStr,
        poolSpotPrice: spotPrice,
      });
      const hasExplicitXUi =
        typeof req.inputAmountUi === "number" &&
        Number.isFinite(req.inputAmountUi) &&
        req.inputAmountUi > 0 &&
        req.inputMint === tokenXMintStr;
      let desiredXUi: number;
      if (hasExplicitXUi) {
        desiredXUi = req.inputAmountUi!;
      } else {
        if (!Number.isFinite(tokenXSpotUsd) || tokenXSpotUsd <= 0) {
          throw new ClmmCodedError(
            "Live USD price unavailable for token sizing — refusing unsafe fallback",
            "PRICE_UNAVAILABLE",
            poolAddr
          );
        }
        desiredXUi = (amountUsd * tokenXWeight) / tokenXSpotUsd;
      }
      const effectiveXUi = req.dryRunMode
        ? Math.min(Math.max(0.02, desiredXUi), 50)
        : Math.max(0.0001, desiredXUi);
      const totalXAmount = new BN(
        Math.max(1, Math.round(effectiveXUi * 10 ** tokenXDecimals)).toString()
      );
      const totalYAmount = DLMM.autoFillYByStrategy(
        activeBin.binId,
        binStep,
        totalXAmount,
        activeBin.xAmount,
        activeBin.yAmount,
        minBinId,
        maxBinId,
        DLMM.StrategyType.Spot
      );

      const clientPosPubkey = req.positionMint
        ? new PublicKey(req.positionMint)
        : null;
      const serverPosKp = clientPosPubkey ? null : Keypair.generate();
      const positionPubKey = clientPosPubkey ?? serverPosKp!.publicKey;

      const legacyTx =
        await dlmmPool.initializePositionAndAddLiquidityByStrategy({
          positionPubKey,
          user: userPubkey,
          totalXAmount,
          totalYAmount,
          strategy: {
            maxBinId,
            minBinId,
            strategyType: DLMM.StrategyType.Spot,
          },
          slippage: slippagePct,
        });

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("processed");
      const v0 = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: legacyTx.instructions,
        }).compileToV0Message()
      );
      assertOnlyAllowedSigners(
        v0,
        [userPubkey, positionPubKey],
        "meteora:lp-deposit"
      );
      if (serverPosKp) {
        v0.sign([serverPosKp]);
      }

      const txBase64 = Buffer.from(v0.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const positionPubkeyStr = positionPubKey.toBase58();
      const requiredClientSigners = clientPosPubkey
        ? [clientPosPubkey.toBase58()]
        : [];
      const compiledTxs: BuiltProtocolTransaction[] = [
        {
          transactionBase64: txBase64,
          labelVi: `Mở vị thế & nạp LP Meteora DLMM (${pairSymbol}, bins ${minBinId}..${maxBinId})`,
          labelEn: `Open & deposit Meteora DLMM LP (${pairSymbol}, bins ${minBinId}..${maxBinId})`,
          lastValidBlockHeight,
          requiredClientSigners,
          positionMint: positionPubkeyStr,
        },
      ];

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : tokenXSpotUsd > 0
            ? tokenXSpotUsd
            : spotPrice;

      return {
        poolAddr,
        compiledTxs,
        simulation,
        minBinId,
        maxBinId,
        spotPrice,
        previewSpotUsd,
        baseAmountUi: isInvertedStableBase
          ? Number(totalYAmount.toString()) / 10 ** tokenYDecimals
          : effectiveXUi,
        positionPubkeyStr,
        requiredClientSigners,
      };
    });

    const ok = built.simulation.ok;
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            req.rangePct ?? lowerPct,
            baseSymbol,
            {
              lowerRangePct: lowerPct,
              upperRangePct: upperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.meteora.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("meteora", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });

    return {
      ok,
      protocol: "meteora",
      protocolLabel: PROTOCOL_PROGRAM_IDS.meteora.label,
      actionKind,
      transactions: ok ? built.compiledTxs : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "DLMM"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Meteora DLMM (removeLiquidity)"
          : "Meteora DLMM (initializePositionAndAddLiquidity)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.minBinId,
      tickUpper: built.maxBinId,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.meteora.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Meteora DLMM (bins ${built.minBinId}..${built.maxBinId} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Meteora DLMM thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Meteora DLMM CPI (bins ${built.minBinId}..${built.maxBinId} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Meteora DLMM CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? null : built.simulation.errSummary,
      warningEn: ok ? null : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("meteora", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error:
              built.simulation.errSummary ?? "Meteora DLMM CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "meteora",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "meteora",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Meteora DLMM transaction build failed"),
      "METEORA_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Lightweight on-chain CLMM LP NFT position scanner (1 batched `getMultipleAccountsInfo` RPC call):
 * inspects wallet NFT mints (amount === 1, decimals === 0) and checks Orca Whirlpool & Raydium CLMM
 * Position PDAs to surface REAL open LP positions in PortfolioPanel!
 */
export async function fetchWalletClmmPositions(
  nftMints: string[]
): Promise<OnChainDefiPosition[]> {
  if (nftMints.length === 0) return [];
  const candidateMints = nftMints.slice(0, 24);
  const raydiumProgram = new PublicKey(PROTOCOL_PROGRAM_IDS.raydium.programId);

  const checks: Array<{
    mint: string;
    protocol: "orca" | "raydium";
    pda: PublicKey;
  }> = [];

  for (const mintStr of candidateMints) {
    try {
      const mintPk = new PublicKey(mintStr);
      const orcaPda = orca.PDAUtil.getPosition(
        orca.ORCA_WHIRLPOOL_PROGRAM_ID,
        mintPk
      ).publicKey;
      checks.push({ mint: mintStr, protocol: "orca", pda: orcaPda });

      const [raydiumPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("position"), mintPk.toBuffer()],
        raydiumProgram
      );
      checks.push({ mint: mintStr, protocol: "raydium", pda: raydiumPda });
    } catch {
      // Ignore malformed mint
    }
  }

  if (checks.length === 0) return [];

  try {
    const infos = await withFailoverConnection(({ connection }) =>
      connection.getMultipleAccountsInfo(
        checks.map((c) => c.pda),
        "processed"
      )
    );
    const positions: OnChainDefiPosition[] = [];
    for (let i = 0; i < checks.length; i += 1) {
      const info = infos[i];
      if (!info) continue;
      const check = checks[i];
      const expectedOwner = PROTOCOL_PROGRAM_IDS[check.protocol].programId;
      if (info.owner.toBase58() !== expectedOwner) continue;

      let poolAddr: string | undefined;
      let metaText = "Active LP NFT";
      if (check.protocol === "orca" && info.data.length >= 96) {
        try {
          const parsed = orca.ParsablePosition.parse(check.pda, info);
          if (parsed) {
            poolAddr = parsed.whirlpool.toBase58();
            metaText = `Ticks ${parsed.tickLowerIndex}..${parsed.tickUpperIndex}`;
          }
        } catch {
          // Keep default metadata
        }
      } else if (check.protocol === "raydium" && info.data.length >= 73) {
        try {
          poolAddr = new PublicKey(info.data.subarray(41, 73)).toBase58();
        } catch {
          // Keep default metadata
        }
      }

      positions.push({
        id: `${check.protocol}-lp-${check.mint}`,
        protocol: check.protocol,
        protocolLabel: PROTOCOL_PROGRAM_IDS[check.protocol].label,
        kind: "clmm-lp",
        label: `${PROTOCOL_PROGRAM_IDS[check.protocol].label} Position`,
        mint: check.mint,
        positionAddress: check.pda.toBase58(),
        poolAddress: poolAddr,
        symbol: "LP NFT",
        valueUsd: 0,
        metaText,
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(
          check.pda.toBase58()
        )}`,
      });
    }
    return positions;
  } catch {
    return [];
  }
}
