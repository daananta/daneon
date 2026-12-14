import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import {
  buildProtocolDeepLink,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { setBoundedMap } from "@/lib/rate-limit";
import {
  detectTokenImpersonation,
  evaluatePreTradeVerdict,
  fetchSolanaMintOnChainIntel,
  normalizeJupiterPriceImpactPct,
  SOL_MINT,
  USDC_MINT,
} from "@/lib/solana-onchain";
import { matchesExactIn } from "@/lib/swap-intent";
import { exactAmountUi, uiAmountToRawString } from "@/lib/swap-utils";
import {
  assertOnlyAllowedSigners,
  buildSolscanProgramOrAccountUrl,
  resolveLiveSpotPriceUsd,
  resolveMintDecimalsOnChain,
  sanitizeProtocolTxError,
  simulateVersionedTxBase64,
  USD_PEGGED_MINTS,
} from "./rpc";
import type { ProtocolTxRequest, ProtocolTxResponse } from "./types";

const JUPITER_PROGRAM_ID = PROTOCOL_PROGRAM_IDS.jupiter.programId;
const JUPITER_QUOTE_URL = "https://api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://api.jup.ag/swap/v1/swap";
const REQUEST_TIMEOUT_MS = 8_000;
const TOKEN_SYMBOL_TIMEOUT_MS = 2_500;
const TOKEN_SYMBOL_CACHE_TTL_MS = 5 * 60_000;

const tokenSymbolCache = new Map<
  string,
  { symbol: string | null; expiresAt: number }
>();

interface RawJupiterQuote {
  outAmount?: string;
  priceImpactPct?: string | number;
  routePlan?: Array<{
    swapInfo?: {
      label?: string;
    };
  }>;
  error?: string;
}

interface RawJupiterSwapResponse {
  swapTransaction?: string;
  lastValidBlockHeight?: number;
  error?: string;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchWithJupiterKey(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveServerTokenSymbol(
  mint: string
): Promise<string | null> {
  const cached = tokenSymbolCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.symbol;
  }

  const cgCfg = getCoinGeckoApiConfig();
  const path = `/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
  const endpoints: Array<{ url: string; headers: Record<string, string> }> = [];
  if (cgCfg.tierMode === "pro") {
    endpoints.push({
      url: `${cgCfg.onchainBaseUrl}${path}`,
      headers: cgCfg.onchainHeaders,
    });
  }
  endpoints.push({
    url: `https://api.geckoterminal.com/api/v2${path}`,
    headers: { Accept: "application/json;version=20230302" },
  });

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(
        endpoint.url,
        { method: "GET", headers: endpoint.headers },
        TOKEN_SYMBOL_TIMEOUT_MS
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        data?: { attributes?: { symbol?: string | null } };
      };
      const rawSym = json?.data?.attributes?.symbol;
      const cleanSym =
        typeof rawSym === "string" && rawSym.trim().length > 0
          ? rawSym.trim().slice(0, 32)
          : null;
      setBoundedMap(
        tokenSymbolCache,
        mint,
        { symbol: cleanSym, expiresAt: Date.now() + TOKEN_SYMBOL_CACHE_TTL_MS },
        200
      );
      return cleanSym;
    } catch {
      // Try next endpoint
    }
  }

  return null;
}

/**
 * Checks whether a live Jupiter `outAmount` drifted below `expectedOutAmountRaw`
 * by more than `slippageBps` (zero-TOCTOU drift guard).
 */
export function checkQuoteDriftExceeded(params: {
  expectedOutAmountRaw?: string | null;
  liveOutAmountRaw?: string | null;
  slippageBps: number;
}): { drifted: boolean; dropBps: number; maxAllowedBps: number } {
  const expStr = params.expectedOutAmountRaw?.trim() ?? "";
  const liveStr = params.liveOutAmountRaw?.trim() ?? "";
  if (!/^\d+$/.test(expStr) || !/^\d+$/.test(liveStr)) {
    return { drifted: false, dropBps: 0, maxAllowedBps: params.slippageBps };
  }
  const expBig = BigInt(expStr);
  const liveBig = BigInt(liveStr);
  if (expBig <= BigInt(0) || liveBig <= BigInt(0) || liveBig >= expBig) {
    return { drifted: false, dropBps: 0, maxAllowedBps: params.slippageBps };
  }
  const maxAllowedBps = Math.min(9_999, Math.max(1, Math.round(params.slippageBps)));
  const dropNumer = (expBig - liveBig) * BigInt(10_000);
  const dropBps = Number(dropNumer / expBig);
  return {
    drifted: dropNumer > expBig * BigInt(maxAllowedBps),
    dropBps,
    maxAllowedBps,
  };
}

/**
 * Zero-TOCTOU Jupiter v6 Swap builder:
 * 1. Fetches fresh quote
 * 2. Runs fail-closed on-chain safety & impersonation checks (unless safe exit or riskOverrideConfirmed)
 * 3. Checks expectedOutAmountRaw drift against slippageBps
 * 4. Builds the exact unsigned VersionedTransaction
 * 5. Simulates THAT EXACT VersionedTransaction via Solana Mainnet RPC before returning!
 */
export async function buildJupiterProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const inputMint = req.inputMint ?? USDC_MINT;
  const outputMint = req.outputMint ?? SOL_MINT;
  const actionKind = req.actionKind ?? "swap";
  const outSymbol = req.outputSymbol || (outputMint === USDC_MINT ? "USDC" : outputMint === SOL_MINT ? "SOL" : "TOKEN");
  const deepLink = buildProtocolDeepLink("jupiter", {
    inputMint,
    outputMint,
    outputSymbol: outSymbol,
  });

  const makeFailure = (
    error: string,
    code: string,
    overrides?: Partial<ProtocolTxResponse>
  ): ProtocolTxResponse => ({
    ok: false,
    protocol: "jupiter",
    protocolLabel: PROTOCOL_PROGRAM_IDS.jupiter.label,
    actionKind,
    transactions: [],
    simulation: {
      ok: false,
      rpcErr: error,
      errSummary: error,
      slot: null,
      unitsConsumed: null,
      programsInvoked: [],
      logs: [],
      targetProgramId: JUPITER_PROGRAM_ID,
      targetProgramInvoked: false,
      rpcEndpointLabel: "solana-rpc",
    },
    inAmountUi: null,
    outAmountUi: null,
    outAmountRaw: null,
    outSymbol,
    priceImpactPct: null,
    routeLabels: [],
    poolAddress: null,
    tickLower: null,
    tickUpper: null,
    lpDepositSplit: null,
    verifiedProgramId: JUPITER_PROGRAM_ID,
    verifiedProgramName: PROTOCOL_PROGRAM_IDS.jupiter.label,
    summaryVi: `Hoán đổi Jupiter thất bại: ${error}`,
    summaryEn: `Jupiter swap failed: ${error}`,
    warningVi: error,
    warningEn: error,
    solscanUrl: buildSolscanProgramOrAccountUrl("jupiter", req.userPublicKey),
    deepLinkUrl: deepLink.url,
    deepLinkLabel: deepLink.label,
    latencyMs: Math.max(1, Date.now() - startedAt),
    error,
    code,
    ...overrides,
  });

  if (inputMint === outputMint) {
    return makeFailure(
      "inputMint and outputMint must differ for Jupiter swap",
      "INVALID_PAIR"
    );
  }

  // Client-supplied symbol impersonation check
  if (req.outputSymbol && !req.riskOverrideConfirmed) {
    const imp = detectTokenImpersonation(req.outputSymbol, outputMint);
    if (imp.isHomograph || imp.isFakeCanonical) {
      return makeFailure(
        imp.reasonEn ||
          `Blocked high-risk token impersonating ${imp.normalizedSymbol}.`,
        "DANGER_RISK_CONFIRM_REQUIRED"
      );
    }
  }

  try {
    const [inDecimals, outDecimals] = await Promise.all([
      resolveMintDecimalsOnChain(inputMint),
      resolveMintDecimalsOnChain(outputMint),
    ]);

    let amountRaw = req.amountRaw ?? "";
    let inAmountUi = req.inputAmountUi ?? 0;

    if (!amountRaw || amountRaw === "0") {
      if (inAmountUi > 0) {
        amountRaw = uiAmountToRawString(inAmountUi, inDecimals);
      } else {
        const amountUsd = req.amountUsd ?? 100;
        if (USD_PEGGED_MINTS.has(inputMint)) {
          inAmountUi = amountUsd;
        } else {
          const spotUsd = await resolveLiveSpotPriceUsd(inputMint);
          if (!Number.isFinite(spotUsd) || spotUsd <= 0) {
            return makeFailure(
              "Live USD price unavailable for token sizing — refusing unsafe fallback",
              "PRICE_UNAVAILABLE"
            );
          }
          inAmountUi = amountUsd / spotUsd;
        }
        amountRaw = uiAmountToRawString(inAmountUi, inDecimals);
      }
    } else if (inAmountUi <= 0) {
      inAmountUi = Number(amountRaw) / 10 ** inDecimals;
    }

    if (!amountRaw || !/^\d+$/.test(amountRaw) || BigInt(amountRaw) <= BigInt(0)) {
      return makeFailure("Input swap amount must be greater than zero", "INVALID_AMOUNT");
    }

    // 1. Live Jupiter quote
    const slippageBps = req.slippageBps ?? 50;
    const quoteUrl = `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
      inputMint
    )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
      amountRaw
    )}&slippageBps=${slippageBps}`;
    const quoteRes = await fetchWithTimeout(quoteUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const quoteJson = (await quoteRes.json()) as RawJupiterQuote;
    const input = exactAmountUi(amountRaw, inDecimals);
    const outAmountUi = exactAmountUi(quoteJson?.outAmount, outDecimals);
    if (!quoteRes.ok || input === null || outAmountUi === null ||
        (req.inputAmountUi !== undefined && req.inputAmountUi !== input) ||
        !matchesExactIn(quoteJson, { inputMint, outputMint, amountRaw, slippageBps })) {
      return makeFailure(
        quoteJson?.error || `Jupiter quote unavailable (HTTP ${quoteRes.status})`,
        "JUPITER_QUOTE_UNAVAILABLE"
      );
    }

    const outAmountRaw = String(quoteJson.outAmount);
    const priceImpactPct = normalizeJupiterPriceImpactPct(quoteJson.priceImpactPct);
    if (priceImpactPct === null) {
      return makeFailure("Jupiter price impact is missing or invalid.", "JUPITER_QUOTE_UNAVAILABLE");
    }
    const routeLabels = Array.from(
      new Set(
        (quoteJson.routePlan ?? [])
          .map((hop) => hop?.swapInfo?.label?.trim())
          .filter((label): label is string => Boolean(label))
      )
    );

    // 1b. Zero-TOCTOU quote drift check against previously simulated output
    if (req.expectedOutAmountRaw) {
      const drift = checkQuoteDriftExceeded({
        expectedOutAmountRaw: req.expectedOutAmountRaw,
        liveOutAmountRaw: outAmountRaw,
        slippageBps,
      });
      if (drift.drifted) {
        return makeFailure(
          `Live Jupiter quote drifted -${(drift.dropBps / 100).toFixed(2)}% below simulated output (limit ${(drift.maxAllowedBps / 100).toFixed(2)}%) — aborted to protect wallet.`,
          "QUOTE_DRIFT_EXCEEDED",
          { outAmountRaw, outAmountUi, priceImpactPct, routeLabels }
        );
      }
    }

    // 2. Fail-closed on-chain safety & server-resolved impersonation gate
    const isSafeExitTarget = outputMint === USDC_MINT || outputMint === SOL_MINT;
    if (!req.dryRunMode && !req.riskOverrideConfirmed && !isSafeExitTarget) {
      const [onChain, resolvedSymbol] = await Promise.all([
        fetchSolanaMintOnChainIntel(outputMint).catch(() => null),
        resolveServerTokenSymbol(outputMint).catch(() => null),
      ]);
      if (!onChain || !onChain.ok) {
        return makeFailure(
          "On-chain safety verification unavailable — retry or pass riskOverrideConfirmed=true if manually verified",
          "SAFETY_GATE_UNAVAILABLE"
        );
      }
      const candidates = Array.from(
        new Set(
          [req.outputSymbol, resolvedSymbol].filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0
          )
        )
      );
      for (const sym of candidates) {
        const imp = detectTokenImpersonation(sym, outputMint);
        if (imp.isHomograph || imp.isFakeCanonical) {
          return makeFailure(
            imp.reasonEn ||
              `Blocked high-risk token impersonating ${imp.normalizedSymbol}.`,
            "DANGER_RISK_CONFIRM_REQUIRED"
          );
        }
      }
      const verdict = evaluatePreTradeVerdict({
        baseMint: outputMint,
        baseSymbol: resolvedSymbol || outSymbol,
        mintAuthorityActive: Boolean(onChain.mintAuthority),
        freezeAuthorityActive: Boolean(onChain.freezeAuthority),
        isToken2022: onChain.tokenProgram === "token-2022",
        hasPermanentDelegate: Boolean(
          onChain.extensions.permanentDelegate ?? onChain.permanentDelegate
        ),
        transferFeeBps:
          onChain.transferFeeBps ??
          onChain.transferFeeBasisPoints ??
          onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
          0,
        hasTransferHook: Boolean(onChain.extensions.transferHook?.programId),
        hasTransferHookAuthority: Boolean(
          !onChain.extensions.transferHook?.programId &&
            onChain.extensions.transferHook?.authority
        ),
        isPaused: Boolean(onChain.extensions.pausableConfig?.paused),
        defaultAccountStateFrozen:
          onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
        hasMintCloseAuthority: Boolean(
          onChain.extensions.mintCloseAuthority ?? onChain.mintCloseAuthority
        ),
        top10Pct: onChain.top10SupplyPct ?? null,
        jupiterImpactPct: priceImpactPct,
      });
      if (priceImpactPct >= 10 || verdict.level === "danger") {
        const failedLabels = verdict.checks
          .filter((c) => c.status === "fail")
          .map((c) => c.detailEn)
          .slice(0, 2)
          .join("; ");
        return makeFailure(
          failedLabels ||
            `Blocked high-risk swap (${priceImpactPct.toFixed(2)}% price impact).`,
          "DANGER_RISK_CONFIRM_REQUIRED"
        );
      }
    }

    // 3. Build EXACT unsigned VersionedTransaction via Jupiter Swap v1
    const priorityFeeTier = req.priorityFeeTier ?? "auto";
    const prioritizationFeeLamports = req.jitoMev
      ? {
          jitoTipLamports:
            priorityFeeTier === "turbo"
              ? 1_000_000
              : priorityFeeTier === "fast"
                ? 300_000
                : 100_000,
        }
      : priorityFeeTier === "turbo"
        ? {
            priorityLevelWithMaxLamports: {
              maxLamports: 2_000_000,
              priorityLevel: "veryHigh",
              global: false,
            },
          }
        : priorityFeeTier === "fast"
          ? {
              priorityLevelWithMaxLamports: {
                maxLamports: 500_000,
                priorityLevel: "high",
                global: false,
              },
            }
          : "auto";

    const swapRes = await fetchWithTimeout(JUPITER_SWAP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        quoteResponse: quoteJson,
        userPublicKey: req.userPublicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports,
      }),
    });
    const swapJson = (await swapRes.json()) as RawJupiterSwapResponse;
    if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
      return makeFailure(
        swapJson?.error ||
          `Jupiter swap transaction build failed (HTTP ${swapRes.status})`,
        "JUPITER_SWAP_BUILD_FAILED"
      );
    }

    // 3b. Verify deserializable VersionedTransaction and strict signer/feePayer invariant
    try {
      const swapTx = VersionedTransaction.deserialize(
        Buffer.from(swapJson.swapTransaction, "base64")
      );
      assertOnlyAllowedSigners(
        swapTx,
        [new PublicKey(req.userPublicKey)],
        "jupiter:swap"
      );
    } catch (signerErr) {
      return makeFailure(
        sanitizeProtocolTxError(
          signerErr,
          "Upstream Jupiter swapTransaction failed signer verification"
        ),
        "UNEXPECTED_SIGNER"
      );
    }

    // 4. ZERO-TOCTOU: Simulate the EXACT built `swapTransaction` before returning!
    const simulation = await simulateVersionedTxBase64({
      txBase64: swapJson.swapTransaction,
      targetProgramId: JUPITER_PROGRAM_ID,
      dryRunMode: req.dryRunMode,
    });

    const ok = simulation.ok;
    const outText = `${outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol}`;

    return {
      ok,
      protocol: "jupiter",
      protocolLabel: PROTOCOL_PROGRAM_IDS.jupiter.label,
      actionKind,
      transactions: ok
        ? [
            {
              transactionBase64: swapJson.swapTransaction,
              labelVi: `Hoán đổi Jupiter → ~${outText}`,
              labelEn: `Jupiter Swap → ~${outText}`,
              lastValidBlockHeight:
                typeof swapJson.lastValidBlockHeight === "number"
                  ? swapJson.lastValidBlockHeight
                  : null,
              requiredClientSigners: [],
              positionMint: null,
            },
          ]
        : [],
      simulation,
      inAmountUi: input,
      outAmountUi,
      outAmountRaw,
      outSymbol,
      priceImpactPct,
      routeLabels,
      poolAddress: null,
      tickLower: null,
      tickUpper: null,
      lpDepositSplit: null,
      verifiedProgramId: JUPITER_PROGRAM_ID,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.jupiter.label,
      summaryVi: ok
        ? `✓ Đã build & tiền kiểm chính xác giao dịch Jupiter (→ ~${outText} · trượt giá ${priceImpactPct.toFixed(2)}%).`
        : `Tiền kiểm giao dịch Jupiter thất bại: ${simulation.errSummary ?? "Lỗi mô phỏng"}`,
      summaryEn: ok
        ? `✓ Built & preflight-simulated exact Jupiter TX (→ ~${outText} · ${priceImpactPct.toFixed(2)}% impact).`
        : `Jupiter transaction preflight failed: ${simulation.errSummary ?? "Simulation error"}`,
      warningVi: ok
        ? priceImpactPct >= 5
          ? `Cảnh báo trượt giá cao (${priceImpactPct.toFixed(2)}%).`
          : null
        : simulation.errSummary,
      warningEn: ok
        ? priceImpactPct >= 5
          ? `High price impact warning (${priceImpactPct.toFixed(2)}%).`
          : null
        : simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("jupiter", req.userPublicKey),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error: simulation.errSummary ?? "Jupiter simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    return makeFailure(
      sanitizeProtocolTxError(err, "Jupiter transaction build failed"),
      "JUPITER_TX_BUILD_FAILED"
    );
  }
}
