import { afterEach, describe, expect, it, vi } from "vitest";
import * as coingecko from "@/lib/coingecko";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import * as solanaOnchain from "@/lib/solana-onchain";
import { runWalletSurgeryAudit } from "@/lib/solana-wallet-surgery";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";

const PAXG_T2022_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
const HONEYPOT_MINT = "HoneyPotMint1111111111111111111111111111111";
const HOOK_T2022_MINT = "HookToken22Mint1111111111111111111111111111";

function makeBaseIntel(
  mint: string,
  overrides: Partial<solanaOnchain.SolanaMintOnChainIntel> = {},
): solanaOnchain.SolanaMintOnChainIntel {
  return {
    mint,
    ok: true,
    rpcStatus: "ok",
    tokenProgram: "spl-token",
    programOwner: solanaOnchain.TOKEN_PROGRAM_ID,
    decimals: 6,
    rawSupply: "1000000000000",
    supplyUi: 1_000_000,
    isInitialized: true,
    mintAuthority: null,
    freezeAuthority: null,
    extensions: {
      permanentDelegate: null,
      transferFeeConfig: null,
      transferHook: null,
      mintCloseAuthority: null,
      confidentialTransferMint: null,
      defaultAccountState: null,
      pausableConfig: null,
      scaledUiAmountMultiplier: null,
      extensionNames: [],
    },
    permanentDelegate: null,
    transferFeeBasisPoints: null,
    transferFeeBps: null,
    maximumFee: null,
    transferHook: null,
    mintCloseAuthority: null,
    top5SupplyPct: 20,
    top10SupplyPct: 30,
    largestAccounts: [],
    largestAccountsStatus: "ok",
    slot: 480_000_000,
    rpcHost: "api.mainnet-beta.solana.com",
    error: null,
    fetchedAt: "2026-12-06T00:00:00Z",
    ...overrides,
  };
}

describe("solana-wallet-surgery exit slippage direction, Token-2022 PAXG & danger flags", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("quotes EXIT/SELL direction (Token -> USDC), classifies Token-2022 PAXG as gold, and flags honeypot + Token-2022 hooks", async () => {
    vi.spyOn(coingecko, "fetchSolanaPools").mockResolvedValue({
      pools: [],
      source: "geckoterminal-public",
    });

    vi.spyOn(solanaOnchain, "fetchSolanaMintOnChainIntel").mockImplementation(
      async (mint) => {
        if (mint === PAXG_T2022_MINT) {
          return makeBaseIntel(mint, {
            tokenProgram: "token-2022",
            programOwner: solanaOnchain.TOKEN_2022_PROGRAM_ID,
            decimals: 6,
            mintAuthority: "PaxosMintAuth111111111111111111111111111111",
            freezeAuthority: "PaxosFreezeAuth1111111111111111111111111111",
            permanentDelegate: "PaxosDelegate111111111111111111111111111111",
            extensions: {
              permanentDelegate: "PaxosDelegate111111111111111111111111111111",
              transferFeeConfig: null,
              transferHook: {
                authority: "PaxosHookAuth111111111111111111111111111111",
                programId: "PaxosHookProg111111111111111111111111111111",
              },
              mintCloseAuthority: null,
              confidentialTransferMint: null,
              defaultAccountState: null,
              pausableConfig: null,
              scaledUiAmountMultiplier: null,
              extensionNames: ["permanentDelegate", "transferHook"],
            },
          });
        }
        if (mint === HOOK_T2022_MINT) {
          return makeBaseIntel(mint, {
            tokenProgram: "token-2022",
            programOwner: solanaOnchain.TOKEN_2022_PROGRAM_ID,
            extensions: {
              permanentDelegate: null,
              transferFeeConfig: null,
              transferHook: {
                authority: "Auth111111111111111111111111111111111111111",
                programId: "HookProg11111111111111111111111111111111111",
              },
              mintCloseAuthority: null,
              confidentialTransferMint: null,
              defaultAccountState: "frozen",
              pausableConfig: { authority: null, paused: true },
              scaledUiAmountMultiplier: null,
              extensionNames: ["transferHook", "defaultAccountState", "pausable"],
            },
          });
        }
        return makeBaseIntel(mint);
      },
    );

    const quoteSpy = vi
      .spyOn(solanaOnchain, "fetchJupiterDirectSwapQuote")
      .mockImplementation(async (params) => {
        if (params.inputMint === HONEYPOT_MINT) {
          return {
            quote: {
              inputMint: params.inputMint,
              outputMint: params.outputMint,
              inAmount: params.amountRaw,
              outAmount: "0",
              inAmountUi: 1000,
              outAmountUi: 0,
              outputDecimals: 6,
              amountUsd: 1000,
              swapUsdValue: 0,
              effectivePriceUsd: 0,
              priceImpactPct: 99.99,
              jupiterPriceImpactPct: 99.99,
              singlePoolImpactPct: 1,
              slippageSavingsPct: 0,
              slippageSavingsUsd: 0,
              slippageBps: 50,
              routePlan: [],
              dexLabels: [],
              verdict: "Thin Global Liquidity",
              verdictDetail: "Unroutable",
              source: "amm-fallback",
              contextSlot: null,
              timeTakenMs: 12,
            },
            comparisonCurve: [],
            fetchedAt: "2026-12-06T00:00:00Z",
            recommendedSplits: 1,
          };
        }
        const observedAt = Date.now();
        return {
          quote: {
            network: "solana",
            inputMint: params.inputMint,
            outputMint: params.outputMint,
            inAmount: params.amountRaw,
            outAmount: "2000000000",
            observedAt, inputDecimals: params.inputDecimals, otherAmountThreshold: "1990000000",
            inAmountUi: 10,
            outAmountUi: 2000,
            outputDecimals: 6,
            amountUsd: 2000,
            swapUsdValue: 2000,
            effectivePriceUsd: 200,
            priceImpactPct: 0.45,
            jupiterPriceImpactPct: 0.45,
            singlePoolImpactPct: 0.5,
            slippageSavingsPct: 0.05,
            slippageSavingsUsd: 1,
            slippageBps: 50,
            routePlan: [{ inputMint: params.inputMint, outputMint: params.outputMint, ammKey: "pool", dexLabel: "Orca", percent: 100 }],
            dexLabels: ["Orca"],
            verdict: "Clean Direct Fill",
            verdictDetail: "Live exit route",
            source: "jupiter-live",
            contextSlot: 480_000_000,
            timeTakenMs: 20,
          },
          comparisonCurve: [],
          fetchedAt: new Date(observedAt).toISOString(),
          recommendedSplits: 1,
        };
      });

    const portfolio: SolanaWalletPortfolio = {
      address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      solBalance: 20,
      solPriceUsd: 100,
      totalValueUsd: 9_000,
      tokenCount: 5,
      token2022Count: 2,
      rpcSource: "mainnet-beta",
      fetchedAt: "2026-12-06T00:00:00Z",
      holdings: [
        {
          mint: solanaOnchain.SOL_MINT,
          symbol: "SOL",
          name: "Solana",
          amount: 20,
          decimals: 9,
          priceUsd: 100,
          valueUsd: 2_000,
          tokenProgram: "native-sol",
        },
        {
          mint: PAXG_T2022_MINT,
          symbol: "GOLD22", // intentionally non-PAXG ticker to prove mint-based gold detection!
          name: "Paxos Gold Token-2022",
          amount: 1,
          decimals: 6,
          priceUsd: 3_000,
          valueUsd: 3_000,
          tokenProgram: "token-2022",
        },
        {
          mint: HONEYPOT_MINT,
          symbol: "TRAP",
          name: "Honeypot Token",
          amount: 10_000,
          decimals: 6,
          priceUsd: 0.15,
          valueUsd: 1_500,
          tokenProgram: "spl-token",
        },
        {
          mint: HOOK_T2022_MINT,
          symbol: "HOOKX",
          name: "Hooked Token-2022",
          amount: 500,
          decimals: 6,
          priceUsd: 3,
          valueUsd: 1_500,
          tokenProgram: "token-2022",
        },
        {
          mint: solanaOnchain.USDC_MINT,
          symbol: "USDC",
          name: "USD Coin",
          amount: 1_000,
          decimals: 6,
          priceUsd: 1,
          valueUsd: 1_000,
          tokenProgram: "spl-token",
        },
      ],
    };

    const report = await runWalletSurgeryAudit({
      address: portfolio.address,
      label: "Audit Test Wallet",
      portfolioOverride: portfolio,
    });

    // 1. Every Jupiter quote MUST be in the EXIT (SELL) direction: Token -> USDC!
    expect(quoteSpy).toHaveBeenCalled();
    for (const [callArgs] of quoteSpy.mock.calls) {
      expect(callArgs.outputMint).toBe(solanaOnchain.USDC_MINT);
      expect(callArgs.inputMint).not.toBe(solanaOnchain.USDC_MINT);
    }

    // 2. Token-2022 PAXG mint is classified as gold bucket ($3,000), NOT risky, and compliance extensions yield "warning" (NEVER "danger"!)
    expect(report.auditedHoldings.find(h => h.mint === solanaOnchain.SOL_MINT)?.exitSlippagePct).toBe(0.45);
    const paxgAudit = report.auditedHoldings.find((h) => h.mint === PAXG_T2022_MINT);
    expect(paxgAudit?.bucket).toBe("gold");
    expect(paxgAudit?.riskLevel).toBe("warning");
    expect(report.goldBeforeUsd).toBeCloseTo(3_000, 1);
    expect(report.stableBeforeUsd).toBeCloseTo(1_000, 1);
    expect(report.riskyBeforeUsd).toBeCloseTo(5_000, 1);
    expect(report.ohlcvSource).toBe("fallback");

    // 2b. buildWalletSurgerySpec propagates ohlcvSource: "fallback" -> isSyntheticFallback: true
    const surgerySpec = buildWalletSurgerySpec({
      report: {
        ...report,
        solCandles90d: [
          { t: 1_700_000_000, d: "D1", c: 100 },
          { t: 1_700_086_400, d: "D2", c: 105 },
          { t: 1_700_172_800, d: "D3", c: 98 },
        ],
        ohlcvSource: "fallback",
      },
      isVi: true,
    });
    const surgeryBt = surgerySpec.widgets.find((w) => w.type === "historical-backtest");
    expect(surgeryBt?.type === "historical-backtest" && surgeryBt.isSyntheticFallback).toBe(true);

    // 3. Keep risk visible even when no real exit quote exists.
    const honeypotAudit = report.auditedHoldings.find((h) => h.mint === HONEYPOT_MINT);
    expect(honeypotAudit?.exitSlippagePct).toBeNull();
    expect(report.maxExitSlippagePct).toBeNull();
    expect(honeypotAudit?.riskLevel).toBe("danger");
    expect(honeypotAudit?.flagsEn.some((f) => f.includes("Jupiter exit quote unavailable"))).toBe(true);

    // 4. Token-2022 transferHook + paused + defaultAccountState=frozen are all caught & flagged danger
    const hookAudit = report.auditedHoldings.find((h) => h.mint === HOOK_T2022_MINT);
    expect(hookAudit?.riskLevel).toBe("danger");
    expect(hookAudit?.flagsEn).toContain("Token-2022 TransferHook");
    expect(hookAudit?.flagsEn).toContain("Transfers Paused");
    expect(hookAudit?.flagsEn).toContain("DefaultAccountState Frozen");
    expect(report.redFlagCount).toBeGreaterThanOrEqual(2);
  });
});
