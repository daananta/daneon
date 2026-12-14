import { fetchPoolOhlcv90d, fetchSolanaPools } from "@/lib/coingecko";
import type {
  HistoricalCandlePoint,
  HistoricalGoldPoint,
} from "@/lib/genui/historical-backtest";
import {
  KNOWN_MINT_DECIMALS,
  detectTokenImpersonation,
  MAJOR_ECOSYSTEM_MINTS,
  REGULATED_CUSTODY_FREEZE_MINTS,
  REGULATED_STABLE_AND_RWA_MINTS,
  SOL_MINT,
  TRUSTED_BRIDGED_AND_LST_MINTS,
  USDC_MINT,
  fetchJupiterDirectSwapQuote,
  fetchSolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import { positiveAtoms } from "./swap-intent";
import { isLiveTicketQuote, quoteIsCurrent } from "./ticket-quote";
import { uiAmountToRawString } from "@/lib/swap-utils";
import type {
  SolanaWalletHolding,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { fetchSolanaWalletPortfolio } from "@/lib/solana-wallet-rpc";

import { STABLE_MINTS, walletLedger } from "./wallet-ledger";

const STABLE_SYMBOLS = new Set<string>([
  "USDC",
  "USDT",
  "PYUSD",
  "USDS",
  "DAI",
  "USDG",
  "EURC",
  "FDUSD",
  "USDY",
]);
const GOLD_MINTS = new Set<string>([
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG (Wormhole)
]);
const GOLD_SYMBOLS = new Set<string>(["PAXG", "XAUT"]);

export interface AuditedWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  amount: number;
  valueUsd: number;
  weightPct: number;
  bucket: "risky" | "gold" | "stable";
  tokenProgram: "native-sol" | "spl-token" | "token-2022";
  hasPermanentDelegate: boolean;
  mintAuthorityActive: boolean;
  freezeAuthorityActive: boolean;
  transferFeeBps: number;
  exitSlippagePct: number | null;
  riskLevel: "danger" | "warning" | "ok";
  flagsVi: string[];
  flagsEn: string[];
}

export interface WalletSurgeryReport {
  address: string;
  label: string;
  source: "mainnet-rpc" | "demo-wallet";
  rpcSource: string;
  balanceSlot?: number;
  totalValueUsd: number;
  ledger?: ReturnType<typeof walletLedger>;
  riskyBeforeUsd: number;
  goldBeforeUsd: number;
  stableBeforeUsd: number;
  riskySharePct: number | null;
  tokenCount: number;
  token2022Count: number;
  redFlagCount: number;
  topRiskSymbol: string;
  topRiskSharePct: number | null;
  maxExitSlippagePct: number | null;
  auditedHoldings: AuditedWalletHolding[];
  solCandles90d: HistoricalCandlePoint[];
  goldCandles90d: HistoricalGoldPoint[];
  ohlcvSource?: "coingecko-pro" | "geckoterminal-public" | "fallback";
  fetchedAt: string;
}

function isStableHolding(h: SolanaWalletHolding): boolean {
  return STABLE_MINTS.has(h.mint);
}

function isGoldHolding(h: SolanaWalletHolding): boolean {
  return GOLD_MINTS.has(h.mint);
}

function r2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

async function fetchSolAndGoldOhlcv90d(): Promise<{
  solCandles90d: HistoricalCandlePoint[];
  goldCandles90d: HistoricalGoldPoint[];
  ohlcvSource: "coingecko-pro" | "geckoterminal-public" | "fallback";
}> {
  try {
    const [topRes, rwaRes] = await Promise.all([
      fetchSolanaPools("", "top-solana"),
      fetchSolanaPools("", "rwa"),
    ]);
    const solPool =
      topRes.pools.find(
        (p) =>
          p.baseMint === SOL_MINT &&
          p.quoteSymbol.toUpperCase() === "USDC" &&
          !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
      );
    const paxgPool = rwaRes.pools.find(
      (p) =>
        GOLD_MINTS.has(p.baseMint) &&
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
    );

    const [solOhlcv, goldOhlcv] = await Promise.all([
      solPool && !topRes.stale
        ? fetchPoolOhlcv90d(solPool.address, solPool, true)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      paxgPool && !rwaRes.stale
        ? fetchPoolOhlcv90d(paxgPool.address, paxgPool, true)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
    ]);

    return {
      solCandles90d: ("stale" in solOhlcv && solOhlcv.stale ? [] : solOhlcv.candles).map((c) => ({
        t: c.timestamp,
        d: c.dateLabel,
        c: c.close,
        h: c.high,
        l: c.low,
      })),
      goldCandles90d: ("stale" in goldOhlcv && goldOhlcv.stale ? [] : goldOhlcv.candles).map((c) => ({
        t: c.timestamp,
        c: c.close,
      })),
      ohlcvSource: solOhlcv.source,
    };
  } catch {
    return { solCandles90d: [], goldCandles90d: [], ohlcvSource: "fallback" };
  }
}

export async function runWalletSurgeryAudit(params: {
  address?: string;
  label?: string;
  portfolioOverride?: SolanaWalletPortfolio | null;
}): Promise<WalletSurgeryReport> {
  const { address, label, portfolioOverride } = params;
  const portfolio: SolanaWalletPortfolio =
    portfolioOverride ??
    (await fetchSolanaWalletPortfolio(
      address?.trim() || "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
    ));

  const ledger = walletLedger(portfolio);
  const valuedHoldings = ledger.spotRows
    .filter(h => h.amount > 0 && h.priceUsd > 0 && Number.isFinite(h.valueUsd) && h.valueUsd > 0)
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const totalValueUsd = ledger.net;
  const weightDenom = Math.max(ledger.spot + ledger.locked, 0.01);

  // Audit top 10 valued positions via Solana Mainnet RPC + Jupiter v1 in parallel, plus 90d OHLCV
  const topToAudit = valuedHoldings.slice(0, 10);

  const [auditedTop, ohlcvBundle] = await Promise.all([
    Promise.all(
      topToAudit.map(async (h): Promise<AuditedWalletHolding> => {
        const stable = isStableHolding(h);
        const gold = !stable && isGoldHolding(h);
        const bucket: AuditedWalletHolding["bucket"] = stable
          ? "stable"
          : gold
            ? "gold"
            : "risky";
        const weightPct = r2((h.valueUsd / weightDenom) * 100);

        const flagsVi: string[] = [];
        const flagsEn: string[] = [];

        let hasPermanentDelegate = false;
        let hasTransferHook = false;
        let isPaused = false;
        let defaultAccountStateFrozen = false;
        let unverifiedExit = false;
        let mintAuthorityActive = false;
        let freezeAuthorityActive = false;
        let transferFeeBps = 0;
        let exitSlippagePct: number | null = h.mint === USDC_MINT ? 0 : null;
        let tokenProgram = h.tokenProgram;

        if (h.mint !== USDC_MINT) {
          const isNativeSol = h.mint === SOL_MINT;
          const quoteProbeUsd = Math.min(Math.max(Math.round(h.valueUsd), 100), 50_000);
          const inputDecimals =
            Number.isInteger(h.decimals) && h.decimals >= 0 && h.decimals <= 18
              ? h.decimals
              : KNOWN_MINT_DECIMALS[h.mint];
          const impliedPrice =
            h.priceUsd > 0
              ? h.priceUsd
              : h.amount > 0 && h.valueUsd > 0
                ? h.valueUsd / h.amount
                : 0;
          // Probe EXIT direction (Token -> USDC) using actual held quantity (capped at $50k equivalent)
          const probeTokenQty =
            h.amount > 0
              ? h.valueUsd > 50_000 && impliedPrice > 0
                ? quoteProbeUsd / impliedPrice
                : h.amount
              : impliedPrice > 0
                ? quoteProbeUsd / impliedPrice
                : 0;
          const exitAmountRaw = h.valueUsd <= 50_000 && h.amountRaw !== undefined
            ? positiveAtoms(h.amountRaw) ? h.amountRaw : "0"
            : probeTokenQty > 0 && inputDecimals !== undefined
              ? uiAmountToRawString(probeTokenQty, inputDecimals)
              : "0";

          const [onChainRes, jupRes] = await Promise.allSettled([
            isNativeSol
              ? Promise.resolve(null)
              : fetchSolanaMintOnChainIntel(h.mint),
            exitAmountRaw !== "0"
              ? fetchJupiterDirectSwapQuote({
                  inputMint: h.mint,
                  outputMint: USDC_MINT,
                  amountRaw: exitAmountRaw,
                  inputDecimals,
                  outputDecimals: 6,
                })
              : Promise.resolve(null),
          ]);

          if (onChainRes.status === "fulfilled" && onChainRes.value?.ok) {
            const oc = onChainRes.value;
            if (oc.tokenProgram === "token-2022") tokenProgram = "token-2022";
            hasPermanentDelegate = Boolean(oc.extensions.permanentDelegate ?? oc.permanentDelegate);
            hasTransferHook = Boolean(oc.extensions.transferHook?.programId);
            isPaused = Boolean(oc.extensions.pausableConfig?.paused);
            defaultAccountStateFrozen =
              oc.extensions.defaultAccountState?.toLowerCase() === "frozen";
            mintAuthorityActive = Boolean(oc.mintAuthority);
            freezeAuthorityActive = Boolean(oc.freezeAuthority);
            transferFeeBps =
              oc.transferFeeBps ??
              oc.extensions.transferFeeConfig?.transferFeeBasisPoints ??
              0;
          }

          if (jupRes.status === "fulfilled" && jupRes.value?.quote) {
            const q = jupRes.value.quote;
            if (isLiveTicketQuote(q, { inputMint: h.mint, outputMint: USDC_MINT, amountRaw: exitAmountRaw, slippageBps: 50 }) &&
                q.inputDecimals === inputDecimals && q.outputDecimals === 6 && q.priceImpactPct === q.jupiterPriceImpactPct &&
                q.observedAt === Date.parse(jupRes.value.fetchedAt) && quoteIsCurrent(q.observedAt, Date.now())) {
              const imp = q.jupiterPriceImpactPct;
              if (imp !== null && Number.isFinite(imp)) {
                exitSlippagePct = r2(imp);
              }
            }
          }
          // An unavailable quote can be a rate limit or timeout. Keep the
          // risk flag without manufacturing an exit price or liquidity diagnosis.
          unverifiedExit = exitSlippagePct === null;
          if (h.valueUsd > 50_000 && exitSlippagePct !== null) {
            flagsVi.push("Trượt giá đo ở ngưỡng $50K");
            flagsEn.push("Exit probe capped at $50K");
          }
        }

        if (tokenProgram === "token-2022" && hasPermanentDelegate) {
          flagsVi.push("Token-2022 PermanentDelegate");
          flagsEn.push("Token-2022 PermanentDelegate");
        } else if (tokenProgram === "token-2022") {
          flagsVi.push("Token-2022");
          flagsEn.push("Token-2022");
        }
        if (hasTransferHook) {
          flagsVi.push("Token-2022 TransferHook");
          flagsEn.push("Token-2022 TransferHook");
        }
        if (isPaused) {
          flagsVi.push("Chuyển khoản bị tạm dừng (Paused)");
          flagsEn.push("Transfers Paused");
        }
        if (defaultAccountStateFrozen) {
          flagsVi.push("Tài khoản mặc định đóng băng");
          flagsEn.push("DefaultAccountState Frozen");
        }
        if (mintAuthorityActive) {
          flagsVi.push("Mint Authority bật");
          flagsEn.push("Mint Auth active");
        }
        if (freezeAuthorityActive) {
          flagsVi.push("Freeze Authority bật");
          flagsEn.push("Freeze Auth active");
        }
        if (transferFeeBps > 0) {
          flagsVi.push(`Phí chuyển ${(transferFeeBps / 100).toFixed(2)}%`);
          flagsEn.push(`TransferFee ${(transferFeeBps / 100).toFixed(2)}%`);
        }
        if (unverifiedExit) {
          flagsVi.push("Chưa xác minh được giá bán trên Jupiter");
          flagsEn.push("Jupiter exit quote unavailable");
        } else if (exitSlippagePct !== null && exitSlippagePct >= 3) {
          flagsVi.push(`Trượt giá xả cao ${exitSlippagePct.toFixed(1)}%`);
          flagsEn.push(`High exit slippage ${exitSlippagePct.toFixed(1)}%`);
        } else if (exitSlippagePct !== null && exitSlippagePct >= 0.8) {
          flagsVi.push(`Thanh khoản mỏng (${exitSlippagePct.toFixed(2)}%)`);
          flagsEn.push(`Thin liquidity (${exitSlippagePct.toFixed(2)}%)`);
        }
        if (bucket === "risky" && weightPct >= 55) {
          flagsVi.push(`Tập trung rủi ro (${weightPct.toFixed(0)}%)`);
          flagsEn.push(`Concentration risk (${weightPct.toFixed(0)}%)`);
        }

        const isRegulatedRwaOrCustody =
          REGULATED_STABLE_AND_RWA_MINTS.has(h.mint) ||
          REGULATED_CUSTODY_FREEZE_MINTS.has(h.mint);
        const identity = detectTokenImpersonation(h.symbol, h.mint);
        const sym = h.symbol.trim().toUpperCase();
        const unverified = identity.isFakeCanonical || identity.isHomograph ||
          (!stable && STABLE_SYMBOLS.has(sym)) || (!gold && GOLD_SYMBOLS.has(sym));
        if (unverified) {
          flagsVi.push("Mint không khớp với mã tài sản đã xác minh");
          flagsEn.push("Unverified mint for this symbol");
        }
        const isDanger =
          unverified || isPaused ||
          defaultAccountStateFrozen ||
          (unverifiedExit && h.mint !== SOL_MINT && !MAJOR_ECOSYSTEM_MINTS.has(h.mint) &&
            !TRUSTED_BRIDGED_AND_LST_MINTS.has(h.mint) && !isRegulatedRwaOrCustody) ||
          (!isRegulatedRwaOrCustody &&
            (hasPermanentDelegate ||
              hasTransferHook ||
              (mintAuthorityActive && freezeAuthorityActive))) ||
          (exitSlippagePct !== null && exitSlippagePct >= 5);
        const isWarn =
          !isDanger &&
          (unverifiedExit || hasPermanentDelegate ||
            hasTransferHook ||
            mintAuthorityActive ||
            freezeAuthorityActive ||
            tokenProgram === "token-2022" ||
            (exitSlippagePct !== null && exitSlippagePct >= 0.8) ||
            (bucket === "risky" && weightPct >= 55));

        return {
          mint: h.mint,
          symbol: h.symbol,
          name: h.name,
          amount: h.amount,
          valueUsd: r2(h.valueUsd),
          weightPct,
          bucket,
          tokenProgram,
          hasPermanentDelegate,
          mintAuthorityActive,
          freezeAuthorityActive,
          transferFeeBps,
          exitSlippagePct,
          riskLevel: isDanger ? "danger" : isWarn ? "warning" : "ok",
          flagsVi,
          flagsEn,
        };
      }),
    ),
    fetchSolAndGoldOhlcv90d(),
  ]);

  let riskyBeforeUsd = 0;
  let goldBeforeUsd = 0;
  let stableBeforeUsd = 0;

  for (const h of valuedHoldings) {
    if (isStableHolding(h)) stableBeforeUsd += h.valueUsd;
    else if (isGoldHolding(h)) goldBeforeUsd += h.valueUsd;
    else riskyBeforeUsd += h.valueUsd;
  }

  for (const p of ledger.assets) {
    if (p.mint && STABLE_MINTS.has(p.mint)) stableBeforeUsd += p.valueUsd;
    else if (p.mint && GOLD_MINTS.has(p.mint)) goldBeforeUsd += p.valueUsd;
    else riskyBeforeUsd += p.valueUsd;
  }
  riskyBeforeUsd = r2(riskyBeforeUsd);
  goldBeforeUsd = r2(goldBeforeUsd);
  stableBeforeUsd = r2(stableBeforeUsd);

  const riskySharePct = ledger.partial || ledger.spot + ledger.locked <= 0 ? null : r2((riskyBeforeUsd / weightDenom) * 100);
  const topRisk =
    auditedTop.find((h) => h.bucket === "risky") ?? auditedTop[0] ?? null;
  const redFlagCount = auditedTop.filter(
    (h) => h.riskLevel === "danger" || h.riskLevel === "warning",
  ).length;
  const measurements = auditedTop.filter(h => h.mint !== USDC_MINT).map(h => h.exitSlippagePct);
  // Do not let partial coverage look like a bound across the portfolio.
  const maxExitSlippagePct = !ledger.readOnly && valuedHoldings.length === auditedTop.length &&
    measurements.length && measurements.every(x => x !== null)
    ? r2(Math.max(...measurements)) : null;

  return {
    address: portfolio.address,
    label:
      label ||
      (portfolio.address === "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY"
        ? "toly.sol"
        : portfolio.address === "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
          ? "Binance Vault"
          : portfolioOverride
            ? "Demo"
            : `${portfolio.address.slice(0, 4)}…${portfolio.address.slice(-4)}`),
    source: portfolioOverride ? "demo-wallet" : "mainnet-rpc",
    rpcSource: portfolio.rpcSource,
    ...(!portfolioOverride && portfolio.balanceSlot ? { balanceSlot: portfolio.balanceSlot } : {}),
    totalValueUsd,
    ledger,
    riskyBeforeUsd,
    goldBeforeUsd,
    stableBeforeUsd,
    riskySharePct,
    tokenCount: portfolio.tokenCount,
    token2022Count: Math.max(
      portfolio.token2022Count,
      auditedTop.filter((h) => h.tokenProgram === "token-2022").length,
    ),
    redFlagCount,
    topRiskSymbol: topRisk?.symbol ?? "—",
    topRiskSharePct: ledger.partial ? null : topRisk?.weightPct ?? riskySharePct,
    maxExitSlippagePct,
    auditedHoldings: auditedTop,
    solCandles90d: ohlcvBundle.solCandles90d,
    goldCandles90d: ohlcvBundle.goldCandles90d,
    ohlcvSource: ohlcvBundle.ohlcvSource,
    fetchedAt: portfolio.fetchedAt,
  };
}
