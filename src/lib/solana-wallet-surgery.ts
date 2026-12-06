import { fetchPoolOhlcv90d, fetchSolanaPools } from "@/lib/coingecko";
import type {
  HistoricalCandlePoint,
  HistoricalGoldPoint,
} from "@/lib/genui/historical-backtest";
import {
  KNOWN_MINT_DECIMALS,
  MAJOR_ECOSYSTEM_MINTS,
  REGULATED_CUSTODY_FREEZE_MINTS,
  REGULATED_STABLE_AND_RWA_MINTS,
  SOL_MINT,
  TRUSTED_BRIDGED_AND_LST_MINTS,
  USDC_MINT,
  fetchJupiterDirectSwapQuote,
  fetchSolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import { uiAmountToRawString } from "@/lib/swap-utils";
import type {
  SolanaWalletHolding,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { fetchSolanaWalletPortfolio } from "@/lib/solana-wallet-rpc";

const STABLE_MINTS = new Set<string>([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u", // FDUSD
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", // USDY (Ondo Treasury RWA)
]);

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
  totalValueUsd: number;
  riskyBeforeUsd: number;
  goldBeforeUsd: number;
  stableBeforeUsd: number;
  riskySharePct: number;
  tokenCount: number;
  token2022Count: number;
  redFlagCount: number;
  topRiskSymbol: string;
  topRiskSharePct: number;
  maxExitSlippagePct: number;
  auditedHoldings: AuditedWalletHolding[];
  solCandles90d: HistoricalCandlePoint[];
  goldCandles90d: HistoricalGoldPoint[];
  ohlcvSource?: "coingecko-pro" | "geckoterminal-public" | "fallback";
  fetchedAt: string;
}

function isStableHolding(h: SolanaWalletHolding): boolean {
  return (
    STABLE_MINTS.has(h.mint) || STABLE_SYMBOLS.has(h.symbol.trim().toUpperCase())
  );
}

function isGoldHolding(h: SolanaWalletHolding): boolean {
  return (
    GOLD_MINTS.has(h.mint) || GOLD_SYMBOLS.has(h.symbol.trim().toUpperCase())
  );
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
          p.baseSymbol.toUpperCase() === "SOL" &&
          p.quoteSymbol.toUpperCase() === "USDC" &&
          !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
      ) ?? topRes.pools[0];
    const paxgPool = rwaRes.pools.find(
      (p) =>
        p.baseSymbol.toUpperCase() === "PAXG" &&
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
    );

    const [solOhlcv, goldOhlcv] = await Promise.all([
      solPool
        ? fetchPoolOhlcv90d(solPool.address, solPool.priceUsd)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      paxgPool
        ? fetchPoolOhlcv90d(paxgPool.address, paxgPool.priceUsd)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
    ]);

    return {
      solCandles90d: solOhlcv.candles.map((c) => ({
        t: c.timestamp,
        d: c.dateLabel,
        c: c.close,
        h: c.high,
        l: c.low,
      })),
      goldCandles90d: goldOhlcv.candles.map((c) => ({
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

  const valuedHoldings = portfolio.holdings
    .filter((h) => Number.isFinite(h.valueUsd) && h.valueUsd > 0.01)
    .sort((a, b) => b.valueUsd - a.valueUsd);

  const rawHoldingsSum = valuedHoldings.reduce((acc, h) => acc + h.valueUsd, 0);
  const totalValueUsd = r2(
    rawHoldingsSum > 0 ? rawHoldingsSum : Math.max(0, portfolio.totalValueUsd),
  );
  const weightDenom = Math.max(totalValueUsd, 0.01);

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
        let noExitLiquidity = false;
        let mintAuthorityActive = false;
        let freezeAuthorityActive = false;
        let transferFeeBps = 0;
        let exitSlippagePct: number | null = stable ? 0 : null;
        let tokenProgram = h.tokenProgram;

        if (!stable) {
          const isNativeSol = h.mint === SOL_MINT || h.tokenProgram === "native-sol";
          const quoteProbeUsd = Math.min(Math.max(Math.round(h.valueUsd), 100), 50_000);
          const inputDecimals =
            Number.isInteger(h.decimals) && h.decimals >= 0 && h.decimals <= 18
              ? h.decimals
              : (KNOWN_MINT_DECIMALS[h.mint] ?? 6);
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
          const exitAmountRaw =
            probeTokenQty > 0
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
                  poolReserveUsd: isNativeSol ? 15_000_000 : 1_000_000,
                  feeBps: 25,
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
            if (q.source === "jupiter-live" && q.outAmount !== "0") {
              const imp = q.jupiterPriceImpactPct;
              if (Number.isFinite(imp)) {
                exitSlippagePct = r2(imp);
              }
            } else if (q.source === "amm-fallback") {
              // Never falsely flag canonical major/bridged/regulated mints as "No Exit Liquidity"
              // during transient Jupiter rate-limit / timeout blips.
              const isCanonicalLiquid =
                isNativeSol ||
                MAJOR_ECOSYSTEM_MINTS.has(h.mint) ||
                TRUSTED_BRIDGED_AND_LST_MINTS.has(h.mint) ||
                REGULATED_STABLE_AND_RWA_MINTS.has(h.mint);
              if (!isCanonicalLiquid) {
                noExitLiquidity = true;
                exitSlippagePct = 99.99;
              }
            }
          }
          if (h.valueUsd > 50_000 && exitSlippagePct !== null && !noExitLiquidity) {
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
        if (noExitLiquidity) {
          flagsVi.push("Không có thanh khoản bán trên Jupiter");
          flagsEn.push("No Jupiter exit liquidity");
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
        const isDanger =
          isPaused ||
          defaultAccountStateFrozen ||
          noExitLiquidity ||
          (!isRegulatedRwaOrCustody &&
            (hasPermanentDelegate ||
              hasTransferHook ||
              (mintAuthorityActive && freezeAuthorityActive))) ||
          (exitSlippagePct !== null && exitSlippagePct >= 5);
        const isWarn =
          !isDanger &&
          (hasPermanentDelegate ||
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

  riskyBeforeUsd = r2(riskyBeforeUsd);
  goldBeforeUsd = r2(goldBeforeUsd);
  stableBeforeUsd = r2(stableBeforeUsd);

  const riskySharePct = r2((riskyBeforeUsd / totalValueUsd) * 100);
  const topRisk =
    auditedTop.find((h) => h.bucket === "risky") ?? auditedTop[0] ?? null;
  const redFlagCount = auditedTop.filter(
    (h) => h.riskLevel === "danger" || h.riskLevel === "warning",
  ).length;
  const maxExitSlippagePct = auditedTop.reduce(
    (acc, h) =>
      h.exitSlippagePct !== null && h.exitSlippagePct > acc
        ? h.exitSlippagePct
        : acc,
    0,
  );

  return {
    address: portfolio.address,
    label:
      label ||
      (portfolio.address === "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY"
        ? "toly.sol"
        : portfolio.address === "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
          ? "Binance Vault"
          : portfolioOverride
            ? "Ví Demo $1K"
            : `${portfolio.address.slice(0, 4)}…${portfolio.address.slice(-4)}`),
    source: portfolioOverride ? "demo-wallet" : "mainnet-rpc",
    rpcSource: portfolio.rpcSource,
    totalValueUsd,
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
    topRiskSymbol: topRisk?.symbol ?? "SOL",
    topRiskSharePct: topRisk?.weightPct ?? riskySharePct,
    maxExitSlippagePct: r2(maxExitSlippagePct),
    auditedHoldings: auditedTop,
    solCandles90d: ohlcvBundle.solCandles90d,
    goldCandles90d: ohlcvBundle.goldCandles90d,
    ohlcvSource: ohlcvBundle.ohlcvSource,
    fetchedAt: portfolio.fetchedAt,
  };
}
