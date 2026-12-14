import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  isPublicDryRunBalanceShortageError,
  isPublicDryRunQuoteVerified,
} from "@/lib/jupiter-simulate";
import {
  computePaperPortfolioStats,
  createInitialPaperWallet,
  depositPaperUsdc,
  executePaperAssetSwap,
  executePaperBuy,
  executePaperSell,
  INITIAL_PAPER_USDC,
  resetPaperWallet,
  topUpPaperUsdcTo,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import {
  CANONICAL_SOLANA_MINTS,
  computeSinglePoolImpactPct,
  detectTokenImpersonation,
  normalizeJupiterPriceImpactPct,
  parseToken2022Extensions,
  SOL_MINT,
  USDC_MINT,
} from "@/lib/solana-onchain";

const PAXG_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

const TOKENS = [
  { mint: SOL_MINT, symbol: "SOL", decimals: 9 },
  { mint: PAXG_MINT, symbol: "PAXG", decimals: 6 },
  { mint: WIF_MINT, symbol: "WIF", decimals: 6 },
  { mint: JUP_MINT, symbol: "JUP", decimals: 6 },
] as const;

interface WalletModel {
  // Shadow state tracks structural validity; real invariants asserted directly after each op
  commandCount: number;
}

interface WalletReal {
  state: PaperWalletState;
}

function assertWalletInvariants(state: PaperWalletState): void {
  expect(Number.isFinite(state.usdcBalance)).toBe(true);
  expect(state.usdcBalance).toBeGreaterThanOrEqual(0);

  for (const [mint, pos] of Object.entries(state.positions)) {
    expect(pos.mint).toBe(mint);
    expect(Number.isFinite(pos.amount)).toBe(true);
    expect(pos.amount).toBeGreaterThan(0);
    expect(Number.isFinite(pos.costBasisUsd)).toBe(true);
    expect(pos.costBasisUsd).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(pos.avgEntryPriceUsd)).toBe(true);
    expect(pos.avgEntryPriceUsd).toBeGreaterThanOrEqual(0);
  }

  const stats = computePaperPortfolioStats(state, {
    [SOL_MINT]: 145,
    [PAXG_MINT]: 3_100,
    [WIF_MINT]: 0.72,
    [JUP_MINT]: 0.92,
  });
  expect(Number.isFinite(stats.totalEquityUsd)).toBe(true);
  expect(stats.totalEquityUsd).toBeGreaterThanOrEqual(0);
  expect(stats.usdcBalance).toBeGreaterThanOrEqual(0);
  expect(stats.positionsValueUsd).toBeGreaterThanOrEqual(0);
  expect(Math.abs(stats.totalEquityUsd - (stats.usdcBalance + stats.positionsValueUsd))).toBeLessThanOrEqual(0.01);
}

type BuyMode = "normal" | "exact" | "micro" | "dust" | "over-small" | "over-large" | "zero" | "negative" | "self-usdc" | "bad-token-qty";

class BuyCommand implements fc.Command<WalletModel, WalletReal> {
  constructor(
    readonly tokenIdx: number,
    readonly mode: BuyMode,
    readonly frac: number,
    readonly price: number,
    readonly overDelta: number,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: WalletModel, r: WalletReal): void {
    m.commandCount += 1;
    const prev = r.state;
    const prevSnapshot = structuredClone(prev);
    const tok = TOKENS[this.tokenIdx];

    let mint: string = tok.mint;
    let usdcSpent: number;
    let tokenReceived: number;

    switch (this.mode) {
      case "normal":
        usdcSpent = Number((prev.usdcBalance * this.frac).toFixed(4));
        tokenReceived = usdcSpent / this.price;
        break;
      case "exact":
        usdcSpent = prev.usdcBalance;
        tokenReceived = usdcSpent / this.price;
        break;
      case "micro":
        usdcSpent = 0.00004;
        tokenReceived = 1;
        break;
      case "dust":
        usdcSpent = 1e-9;
        tokenReceived = 1;
        break;
      case "over-small":
        // Explicitly exceed balance by a small positive amount (including subtle 1e-5..1e-2)
        usdcSpent = prev.usdcBalance + this.overDelta;
        tokenReceived = Math.max(1, usdcSpent / this.price);
        break;
      case "over-large":
        usdcSpent = prev.usdcBalance + 500 + this.overDelta * 1000;
        tokenReceived = usdcSpent / this.price;
        break;
      case "zero":
        usdcSpent = 0;
        tokenReceived = 1;
        break;
      case "negative":
        usdcSpent = -Math.max(1, this.price);
        tokenReceived = 1;
        break;
      case "self-usdc":
        mint = USDC_MINT;
        usdcSpent = Math.min(10, prev.usdcBalance);
        tokenReceived = 10;
        break;
      case "bad-token-qty":
        usdcSpent = Math.min(10, prev.usdcBalance);
        tokenReceived = -5;
        break;
    }

    const res = executePaperBuy(prev, {
      mint,
      symbol: tok.symbol,
      decimals: tok.decimals,
      usdcSpent,
      tokenReceived,
    });

    const buyTol = Math.min(1e-4, Math.max(0, prev.usdcBalance) * 1e-4);
    const mustReject =
      mint === USDC_MINT ||
      !Number.isFinite(usdcSpent) ||
      usdcSpent <= 0 ||
      !Number.isFinite(tokenReceived) ||
      tokenReceived <= 0 ||
      usdcSpent > prev.usdcBalance + buyTol ||
      Number(Math.min(usdcSpent, prev.usdcBalance).toFixed(6)) <= 0;

    if (mustReject) {
      expect(res.ok, `Buy MUST reject (mode=${this.mode}, spent=${usdcSpent}, bal=${prev.usdcBalance})`).toBe(false);
    }

    if (!res.ok) {
      // Atomic rejection: state must be 100% untouched
      expect(res.state).toEqual(prevSnapshot);
    } else {
      // Every accepted buy MUST strictly decrease usdcBalance (0 free-token rounding glitches!) and stay >= 0
      expect(res.trade.inAmountUi).toBeLessThanOrEqual(prev.usdcBalance + 1e-6);
      expect(res.state.usdcBalance).toBeGreaterThanOrEqual(0);
      expect(res.state.usdcBalance).toBeLessThan(prev.usdcBalance);
    }

    r.state = res.state;
    assertWalletInvariants(r.state);
  }

  toString(): string {
    return `Buy(${TOKENS[this.tokenIdx].symbol}, mode=${this.mode}, frac=${this.frac.toFixed(3)}, over=${this.overDelta})`;
  }
}

type SellMode = "partial" | "full" | "over-small" | "over-large" | "zero" | "negative" | "bad-proceeds";

class SellCommand implements fc.Command<WalletModel, WalletReal> {
  constructor(
    readonly tokenIdx: number,
    readonly mode: SellMode,
    readonly frac: number,
    readonly price: number,
    readonly overDelta: number,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: WalletModel, r: WalletReal): void {
    m.commandCount += 1;
    const prev = r.state;
    const prevSnapshot = structuredClone(prev);
    const tok = TOKENS[this.tokenIdx];
    const held = prev.positions[tok.mint]?.amount ?? 0;

    let tokenSold: number;
    let usdcReceived: number;

    switch (this.mode) {
      case "partial":
        tokenSold = held * this.frac;
        usdcReceived = Math.max(0.01, tokenSold * this.price);
        break;
      case "full":
        tokenSold = held;
        usdcReceived = Math.max(0.01, held * this.price);
        break;
      case "over-small":
        tokenSold = held + this.overDelta;
        usdcReceived = Math.max(0.01, tokenSold * this.price);
        break;
      case "over-large":
        tokenSold = held + 100 + this.overDelta * 100;
        usdcReceived = Math.max(1, tokenSold * this.price);
        break;
      case "zero":
        tokenSold = 0;
        usdcReceived = 10;
        break;
      case "negative":
        tokenSold = -1;
        usdcReceived = 10;
        break;
      case "bad-proceeds":
        tokenSold = held > 0 ? held * 0.5 : 1;
        usdcReceived = -5;
        break;
    }

    const res = executePaperSell(prev, {
      mint: tok.mint,
      symbol: tok.symbol,
      tokenSold,
      usdcReceived,
    });

    const sellTol = Math.min(1e-6, held * 1e-5);
    const mustReject =
      held <= 0 ||
      !Number.isFinite(tokenSold) ||
      tokenSold <= 0 ||
      !Number.isFinite(usdcReceived) ||
      usdcReceived <= 0 ||
      tokenSold > held + sellTol;

    if (mustReject) {
      expect(res.ok, `Sell MUST reject (mode=${this.mode}, sold=${tokenSold}, held=${held})`).toBe(false);
    }

    if (!res.ok) {
      expect(res.state).toEqual(prevSnapshot);
    } else {
      expect(res.trade.inAmountUi).toBeLessThanOrEqual(held + 1e-8);
      expect(res.state.usdcBalance).toBeGreaterThan(prev.usdcBalance);
    }

    r.state = res.state;
    assertWalletInvariants(r.state);
  }

  toString(): string {
    return `Sell(${TOKENS[this.tokenIdx].symbol}, mode=${this.mode}, over=${this.overDelta})`;
  }
}

class AssetSwapCommand implements fc.Command<WalletModel, WalletReal> {
  constructor(
    readonly fromIdx: number,
    readonly toIdx: number,
    readonly overHeld: boolean,
    readonly frac: number,
    readonly overDelta: number,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: WalletModel, r: WalletReal): void {
    m.commandCount += 1;
    const prev = r.state;
    const prevSnapshot = structuredClone(prev);
    const fromTok = TOKENS[this.fromIdx];
    const toTok = TOKENS[this.toIdx];
    const held = prev.positions[fromTok.mint]?.amount ?? 0;

    const fromAmount = this.overHeld ? held + this.overDelta : held * this.frac;
    const toAmount = Math.max(0.001, fromAmount * 1.25);

    const res = executePaperAssetSwap(prev, {
      fromMint: fromTok.mint,
      fromSymbol: fromTok.symbol,
      fromAmount,
      toMint: toTok.mint,
      toSymbol: toTok.symbol,
      toAmount,
    });

    const swapTol = Math.min(1e-6, held * 1e-5);
    const mustReject =
      fromTok.mint === toTok.mint || held <= 0 || fromAmount <= 0 || fromAmount > held + swapTol;
    if (mustReject) {
      expect(res.ok, `AssetSwap MUST reject (from=${fromAmount}, held=${held})`).toBe(false);
    }
    if (!res.ok) {
      expect(res.state).toEqual(prevSnapshot);
    } else {
      expect(res.trade.inAmountUi).toBeLessThanOrEqual(held + 1e-8);
    }

    r.state = res.state;
    assertWalletInvariants(r.state);
  }

  toString(): string {
    return `AssetSwap(${TOKENS[this.fromIdx].symbol}->${TOKENS[this.toIdx].symbol}, over=${this.overHeld})`;
  }
}

class TopUpCommand implements fc.Command<WalletModel, WalletReal> {
  constructor(
    readonly kind: "deposit" | "topup",
    readonly amount: number,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: WalletModel, r: WalletReal): void {
    m.commandCount += 1;
    const prev = r.state;
    const prevSnapshot = structuredClone(prev);

    const next =
      this.kind === "deposit"
        ? depositPaperUsdc(prev, this.amount)
        : topUpPaperUsdcTo(prev, this.amount);

    if (!Number.isFinite(this.amount) || this.amount <= 0) {
      expect(next).toEqual(prevSnapshot);
    } else if (this.kind === "topup" && this.amount <= prev.usdcBalance) {
      expect(next).toEqual(prevSnapshot);
    } else {
      expect(next.usdcBalance).toBeGreaterThanOrEqual(prev.usdcBalance);
    }

    r.state = next;
    assertWalletInvariants(r.state);
  }

  toString(): string {
    return `TopUp(${this.kind}, ${this.amount})`;
  }
}

class ResetCommand implements fc.Command<WalletModel, WalletReal> {
  check(): boolean {
    return true;
  }

  run(m: WalletModel, r: WalletReal): void {
    m.commandCount += 1;
    const next = resetPaperWallet();
    expect(next.usdcBalance).toBe(INITIAL_PAPER_USDC);
    expect(Object.keys(next.positions)).toEqual([]);
    expect(next.trades).toEqual([]);
    r.state = next;
    assertWalletInvariants(r.state);
  }

  toString(): string {
    return "Reset()";
  }
}

const arbPaperCommands = fc.commands(
  [
    fc
      .tuple(
        fc.integer({ min: 0, max: TOKENS.length - 1 }),
        fc.constantFrom<BuyMode>(
          "normal",
          "exact",
          "micro",
          "dust",
          "over-small",
          "over-large",
          "zero",
          "negative",
          "self-usdc",
          "bad-token-qty",
        ),
        fc.double({ min: 0.05, max: 0.95, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.25, max: 3_500, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom(5e-5, 2e-4, 0.01, 0.5, 10),
      )
      .map(([idx, mode, frac, price, delta]) => new BuyCommand(idx, mode, frac, price, delta)),
    fc
      .tuple(
        fc.integer({ min: 0, max: TOKENS.length - 1 }),
        fc.constantFrom<SellMode>(
          "partial",
          "full",
          "over-small",
          "over-large",
          "zero",
          "negative",
          "bad-proceeds",
        ),
        fc.double({ min: 0.05, max: 0.95, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.25, max: 3_500, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom(5e-7, 2e-6, 1e-4, 0.01, 5),
      )
      .map(([idx, mode, frac, price, delta]) => new SellCommand(idx, mode, frac, price, delta)),
    fc
      .tuple(
        fc.integer({ min: 0, max: TOKENS.length - 1 }),
        fc.integer({ min: 0, max: TOKENS.length - 1 }),
        fc.boolean(),
        fc.double({ min: 0.1, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom(1e-7, 1e-5, 0.5),
      )
      .map(([f, t, over, frac, delta]) => new AssetSwapCommand(f, t, over, frac, delta)),
    fc
      .tuple(
        fc.constantFrom<"deposit" | "topup">("deposit", "topup"),
        fc.oneof(
          fc.constantFrom(-100, 0, Number.NaN, Number.POSITIVE_INFINITY),
          fc.double({ min: 1, max: 50_000, noNaN: true, noDefaultInfinity: true }),
        ),
      )
      .map(([kind, amt]) => new TopUpCommand(kind, amt)),
    fc.constant(new ResetCommand()),
  ],
  { maxCommands: 30 },
);

// ---------------------------------------------------------------------------
// Dry-Run Risk Error Arbitraries
// ---------------------------------------------------------------------------

const CRITICAL_RISK_STRINGS = [
  "AccountFrozen",
  "accountfrozen",
  "Error: Account is frozen",
  "Program Tokenkeg failed: custom program error: 0x11",
  "Program Tokenkeg failed: custom program error: 0x0011",
  "Program Tokenkeg failed: custom program error: 17",
  "InstructionError(0, Custom(17))",
  "AnchorError: Error Number: 17",
  "0X11",
  "InstructionError Custom: 17",
  "CUSTOM:17",
  "SlippageToleranceExceeded",
  "AnchorError: Error Number: 6001. Slippage exceeded",
  "custom program error: 0x1771",
  "NotEnoughAccountKeys (6002)",
  "TransferHook execution failed",
  "Transfer Hook execution failed",
  "Program failed: IllegalOwner",
  "Program log: Illegal Owner",
  "AnchorError: ReserveStale",
  "Program log: Reserve is stale",
  "Error Number: 6069",
  "custom program error: 0x17b5",
  "OwnerMismatch on token account",
  "InvalidMint detected",
  "ConstraintTokenMint violated",
  "RouteNotFound (6008)",
  "ExactOutAmountNotMatched (6017)",
  "InvalidTickArray",
  "InvalidProgramId",
] as const;

const CRITICAL_RISK_CUSTOM_CODES = [17, 6001, 6002, 6008, 6009, 6017, 6069] as const;

const BENIGN_BALANCE_NOISE = [
  "InsufficientFunds",
  "Program log: Error: insufficient funds",
  "AccountNotFound",
  "AccountNotInitialized (3012 / 0xbc4)",
  "custom program error: 0x1",
  "Custom: 6024",
  "public dry-run signer has 0 balance",
] as const;

describe("Layer 3 PBT — Paper Wallet, Dry-Run Simulation Guards & On-Chain Safety", () => {
  // =========================================================================
  // 3.1 Stateful Paper Wallet Model-Based PBT (`fc.commands`)
  // =========================================================================
  it("PBT-3.1: Paper Wallet Buy -> Sell -> AssetSwap -> TopUp -> Reset never yields negative balances and atomically rejects overdrafts", () => {
    fc.assert(
      fc.property(arbPaperCommands, (cmds) => {
        fc.modelRun(
          () => ({
            model: { commandCount: 0 },
            real: { state: createInitialPaperWallet() },
          }),
          cmds,
        );
      }),
      { seed: 2026121301, numRuns: 150 },
    );
  });

  // =========================================================================
  // 3.2 Dry-Run Safety Guards (`jupiter-simulate.ts`)
  // =========================================================================
  it("PBT-3.2a: isPublicDryRunBalanceShortageError ALWAYS returns false when ANY critical risk error appears in rpcErr, logs, or errSummary (even mixed with balance errors)", () => {
    const arbRiskPayload = fc
      .tuple(
        fc.constantFrom(...CRITICAL_RISK_STRINGS),
        fc.constantFrom(...CRITICAL_RISK_CUSTOM_CODES),
        fc.constantFrom<
          "logs" | "summary" | "rpcErr-str" | "rpcErr-ix-str" | "rpcErr-ix-custom" | "rpcErr-bare-custom" | "rpcErr-nested-custom" | "rpcErr-str-custom"
        >(
          "logs",
          "summary",
          "rpcErr-str",
          "rpcErr-ix-str",
          "rpcErr-ix-custom",
          "rpcErr-bare-custom",
          "rpcErr-nested-custom",
          "rpcErr-str-custom",
        ),
        fc.boolean(),
        fc.constantFrom(...BENIGN_BALANCE_NOISE),
        fc.array(fc.constantFrom("Program JUP6 invoke [1]", "Program log: ok", "Program consumed 40000"), {
          minLength: 0,
          maxLength: 3,
        }),
      )
      .map(([riskStr, riskCode, placement, mixWithBalance, balNoise, baseLogs]) => {
        let rpcErr: unknown = mixWithBalance ? { InstructionError: [0, { Custom: 1 }] } : null;
        const logs: string[] = [...baseLogs];
        let errSummary: string | null = mixWithBalance ? balNoise : null;

        if (mixWithBalance) {
          logs.push(`Program log: ${balNoise}`);
        }

        if (placement === "logs") {
          logs.push(`Program log: ${riskStr}`);
        } else if (placement === "summary") {
          errSummary = mixWithBalance ? `${balNoise} | ${riskStr}` : riskStr;
        } else if (placement === "rpcErr-str") {
          rpcErr = mixWithBalance ? `${balNoise}; ${riskStr}` : riskStr;
        } else if (placement === "rpcErr-ix-str") {
          rpcErr = { InstructionError: [1, mixWithBalance ? `${balNoise}: ${riskStr}` : riskStr] };
        } else if (placement === "rpcErr-bare-custom") {
          rpcErr = { Custom: riskCode };
        } else if (placement === "rpcErr-nested-custom") {
          rpcErr = { err: { InstructionError: [0, { Custom: riskCode }] } };
        } else if (placement === "rpcErr-str-custom") {
          rpcErr = { InstructionError: [0, { Custom: String(riskCode) }] };
        } else {
          rpcErr = { InstructionError: [2, { Custom: riskCode }] };
        }

        return { rpcErr, logs, errSummary, placement, riskStr, riskCode, mixWithBalance };
      });

    fc.assert(
      fc.property(arbRiskPayload, ({ rpcErr, logs, errSummary }) => {
        expect(isPublicDryRunBalanceShortageError({ rpcErr, logs, errSummary })).toBe(false);
      }),
      { seed: 2026121302, numRuns: 200 },
    );

    // Also verify isPublicDryRunQuoteVerified NEVER returns true when critical risk error is present,
    // EVEN IF signerBalanceLimited was optimistically set to true!
    fc.assert(
      fc.property(arbRiskPayload, fc.boolean(), ({ rpcErr, logs, errSummary }, signerBalanceLimited) => {
        expect(
          isPublicDryRunQuoteVerified({
            simulationMode: "public-dry-run",
            ok: false,
            hasValidQuote: true,
            targetProgramInvoked: true,
            signerBalanceLimited,
            rpcErr,
            logs,
            errSummary,
          }),
        ).toBe(false);
      }),
      { seed: 2026121303, numRuns: 200 },
    );
  });

  it("PBT-3.2b: When simulationMode !== 'public-dry-run', isPublicDryRunQuoteVerified ALWAYS returns false when ok !== true", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"connected-wallet" | "rpc-verify">("connected-wallet", "rpc-verify"),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(...BENIGN_BALANCE_NOISE),
        (simulationMode, hasValidQuote, targetProgramInvoked, signerBalanceLimited, balNoise) => {
          const verified = isPublicDryRunQuoteVerified({
            simulationMode,
            ok: false,
            hasValidQuote,
            targetProgramInvoked,
            signerBalanceLimited,
            rpcErr: { InstructionError: [0, { Custom: 1 }] },
            logs: [`Program log: ${balNoise}`],
            errSummary: balNoise,
          });
          expect(verified).toBe(false);
        },
      ),
      { seed: 2026121304, numRuns: 150 },
    );

    // Also verify ok=true, hasValidQuote=false, or targetProgramInvoked=false ALWAYS returns false
    fc.assert(
      fc.property(
        fc.constantFrom<"connected-wallet" | "public-dry-run" | "rpc-verify">(
          "connected-wallet",
          "public-dry-run",
          "rpc-verify",
        ),
        fc.boolean(),
        (simulationMode, signerBalanceLimited) => {
          expect(
            isPublicDryRunQuoteVerified({
              simulationMode,
              ok: true,
              hasValidQuote: true,
              targetProgramInvoked: true,
              signerBalanceLimited,
              rpcErr: null,
              logs: ["Program log: InsufficientFunds"],
              errSummary: "InsufficientFunds",
            }),
          ).toBe(false);
          expect(
            isPublicDryRunQuoteVerified({
              simulationMode: "public-dry-run",
              ok: false,
              hasValidQuote: false,
              targetProgramInvoked: true,
              signerBalanceLimited,
              rpcErr: { InstructionError: [0, { Custom: 1 }] },
              logs: ["Program log: InsufficientFunds"],
              errSummary: "InsufficientFunds",
            }),
          ).toBe(false);
          expect(
            isPublicDryRunQuoteVerified({
              simulationMode: "public-dry-run",
              ok: false,
              hasValidQuote: true,
              targetProgramInvoked: false,
              signerBalanceLimited,
              rpcErr: { InstructionError: [0, { Custom: 1 }] },
              logs: ["Program log: InsufficientFunds"],
              errSummary: "InsufficientFunds",
            }),
          ).toBe(false);
        },
      ),
      { seed: 2026121310, numRuns: 100 },
    );
  });

  it("PBT-3.2c: Pure balance shortage in public-dry-run (with zero critical risk errors) returns true cleanly", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...BENIGN_BALANCE_NOISE),
        fc.constantFrom(1, 3012, 6024, 6025),
        fc.boolean(),
        (balNoise, customCode, useCustomObj) => {
          const rpcErr = useCustomObj ? { InstructionError: [0, { Custom: customCode }] } : balNoise;
          const logs = ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]", `Program log: ${balNoise}`];
          expect(
            isPublicDryRunBalanceShortageError({
              rpcErr,
              logs,
              errSummary: balNoise,
            }),
          ).toBe(true);
          expect(
            isPublicDryRunQuoteVerified({
              simulationMode: "public-dry-run",
              ok: false,
              hasValidQuote: true,
              targetProgramInvoked: true,
              rpcErr,
              logs,
              errSummary: balNoise,
            }),
          ).toBe(true);
        },
      ),
      { seed: 2026121305, numRuns: 100 },
    );
  });

  // =========================================================================
  // 3.3 Solana On-Chain Safety Invariants (`solana-onchain.ts`)
  // =========================================================================
  it("PBT-3.3: Single-pool slippage bounds & monotonicity, Jupiter impact normalization, Impersonation & Token-2022 parser safety", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 10_000_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 10_000_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -100, max: 100_000_000, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 1000 }),
        (sizeA, sizeDelta, reserveUsd, feeBps) => {
          const impA = computeSinglePoolImpactPct(sizeA, reserveUsd, feeBps);
          const impB = computeSinglePoolImpactPct(sizeA + sizeDelta, reserveUsd, feeBps);
          expect(Number.isFinite(impA)).toBe(true);
          expect(impA).toBeGreaterThanOrEqual(0);
          expect(impA).toBeLessThanOrEqual(99.99);
          expect(impB).toBeGreaterThanOrEqual(impA);
          if (sizeA > 0 && reserveUsd <= 0) {
            expect(impA).toBe(99.99);
          }
        },
      ),
      { seed: 2026121306, numRuns: 150 },
    );

    fc.assert(
      fc.property(
        fc.oneof(
          fc.double({ min: -10, max: 100, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: -10, max: 100, noNaN: true, noDefaultInfinity: true }).map(String),
          fc.constantFrom(undefined, "", "NaN", "Infinity"),
        ),
        (raw) => {
          const pct = normalizeJupiterPriceImpactPct(raw);
          const n = Number(raw);
          if (raw === "" || !Number.isFinite(n) || n < 0 || n > 1) {
            expect(pct).toBeNull();
          } else {
            expect(Number.isFinite(pct)).toBe(true);
            expect(pct).toBeGreaterThanOrEqual(0);
            expect(pct).toBeLessThanOrEqual(100);
            expect(pct).toBeCloseTo(n * 100, 11);
          }
        },
      ),
      { seed: 2026121307, numRuns: 150 },
    );

    // Canonical symbols with non-canonical 44-char mints MUST ALWAYS be caught as fake
    const canonicalKeys = Object.keys(CANONICAL_SOLANA_MINTS);
    fc.assert(
      fc.property(
        fc.constantFrom(...canonicalKeys),
        fc.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
        (sym, randomMint) => {
          const canonicalSet = CANONICAL_SOLANA_MINTS[sym];
          const res = detectTokenImpersonation(sym, randomMint);
          if (!canonicalSet.has(randomMint)) {
            expect(res.isFakeCanonical).toBe(true);
          } else {
            expect(res.isFakeCanonical).toBe(false);
          }
          expect(res.isHomograph).toBe(false);
        },
      ),
      { seed: 2026121308, numRuns: 150 },
    );

    // Token-2022 extension parser never throws and clamps fee bps >= 0
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            extension: fc.constantFrom(
              "permanentDelegate",
              "transferFeeConfig",
              "transferHook",
              "mintCloseAuthority",
              "defaultAccountState",
              "pausableConfig",
              "unknownExt",
            ),
            state: fc.record({
              delegate: fc.option(fc.string({ maxLength: 50 }), { nil: undefined }),
              transferFeeBasisPoints: fc.integer({ min: -500, max: 20_000 }),
              maximumFee: fc.integer({ min: -100, max: 1_000_000 }),
              programId: fc.option(fc.string({ maxLength: 50 }), { nil: undefined }),
              paused: fc.boolean(),
            }),
          }),
          { maxLength: 6 },
        ),
        (rawExts) => {
          const parsed = parseToken2022Extensions(rawExts);
          if (parsed.transferFeeConfig) {
            expect(parsed.transferFeeConfig.transferFeeBasisPoints).toBeGreaterThanOrEqual(0);
            expect(parsed.transferFeeConfig.maximumFee).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { seed: 2026121309, numRuns: 100 },
    );
  });

  // Permanent shrunk counterexample regression (Bug #3)
  it("Regression #3: critical risk inside rpcErr or alongside signerBalanceLimited=true is NEVER masked as balance shortage", () => {
    const payload = {
      rpcErr: { InstructionError: [1, "InsufficientFunds: AccountFrozen"] },
      logs: ["Program log: InsufficientFunds"],
      errSummary: "InsufficientFunds",
    };
    expect(isPublicDryRunBalanceShortageError(payload)).toBe(false);
    expect(
      isPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        hasValidQuote: true,
        targetProgramInvoked: true,
        signerBalanceLimited: true,
        ...payload,
      }),
    ).toBe(false);
  });

  // Permanent regressions for Review Bugs #23 & #24 (11 dry-run bypass shapes & paper-wallet micro-buy/overdraft)
  it("Regressions #23 & #24: All 11 nested/spaced/Custom(17) dry-run risk shapes return false & paper-wallet micro-buy strictly debits USDC", () => {
    const bypassCases = [
      { rpcErr: { Custom: 17 }, logs: ["Program log: InsufficientFunds"], errSummary: "InsufficientFunds" },
      { rpcErr: { err: { InstructionError: [0, { Custom: 17 }] } }, logs: ["Program log: InsufficientFunds"], errSummary: "InsufficientFunds" },
      { rpcErr: { InstructionError: [0, { Custom: "17" }] }, logs: ["Program log: InsufficientFunds"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["Program Tokenkeg failed: custom program error: 17"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["InstructionError(0, Custom(17))"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["AnchorError: Error Number: 17"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["Program Tokenkeg failed: custom program error: 0x0011"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["Program log: Transfer Hook execution failed"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["Program log: Illegal Owner"], errSummary: "InsufficientFunds" },
      { rpcErr: "InsufficientFunds", logs: ["Program log: Reserve is stale"], errSummary: "InsufficientFunds" },
      { rpcErr: { InstructionError: [0, { Custom: 6002 }] }, logs: ["Program log: InsufficientFunds"], errSummary: "InsufficientFunds" },
    ];
    for (const c of bypassCases) {
      expect(isPublicDryRunBalanceShortageError(c)).toBe(false);
      expect(
        isPublicDryRunQuoteVerified({
          simulationMode: "public-dry-run",
          ok: false,
          hasValidQuote: true,
          targetProgramInvoked: true,
          signerBalanceLimited: true,
          ...c,
        }),
      ).toBe(false);
    }

    // Paper wallet micro-buy strictly debits 6-decimal USDC (no free-token rounding glitch) & rejects 280% tiny-balance overdraft
    const w0 = createInitialPaperWallet();
    const micro = executePaperBuy(w0, { mint: SOL_MINT, symbol: "SOL", usdcSpent: 0.00004, tokenReceived: 1 });
    expect(micro.ok).toBe(true);
    expect(micro.state.usdcBalance).toBe(999.99996);

    const tinyOver = executePaperBuy({ ...w0, usdcBalance: 0.00005 }, { mint: SOL_MINT, symbol: "SOL", usdcSpent: 0.00014, tokenReceived: 1 });
    expect(tinyOver.ok).toBe(false);
    expect(tinyOver.state.usdcBalance).toBe(0.00005);

    const dustBuy = executePaperBuy(w0, { mint: SOL_MINT, symbol: "SOL", usdcSpent: 1e-9, tokenReceived: 1 });
    expect(dustBuy.ok).toBe(false);
    expect(dustBuy.state).toEqual(w0);
  });
});
