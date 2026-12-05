import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  extractInvokedProgramsFromLogs,
  JupiterSimulateRequestSchema,
  PUBLIC_DRY_RUN_SIGNER,
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
  summarizeSimulationError,
} from "@/lib/jupiter-simulate";
import { POST } from "@/app/api/jupiter-simulate/route";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_MINT = "So11111111111111111111111111111111111111112";

describe("extractInvokedProgramsFromLogs", () => {
  it("extracts and deduplicates known Solana CPI programs in invocation order", () => {
    const sampleLogs = [
      "Program ComputeBudget111111111111111111111111111111 invoke [1]",
      "Program ComputeBudget111111111111111111111111111111 success",
      "Program ComputeBudget111111111111111111111111111111 invoke [1]",
      "Program ComputeBudget111111111111111111111111111111 success",
      "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
      "Program log: Instruction: Route",
      "Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc invoke [2]",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [3]",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA consumed 4645 of 190000 compute units",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA success",
      "Program CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK invoke [2]",
      "Program LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo invoke [2]",
      "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [3]",
      "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
      "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [2]",
      "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 success",
    ];

    expect(extractInvokedProgramsFromLogs(sampleLogs)).toEqual([
      "ComputeBudget",
      "Jupiter v6",
      "Orca Whirlpool",
      "SPL Token",
      "Raydium CLMM",
      "Meteora DLMM",
      "Token-2022",
    ]);
  });

  it("abbreviates unknown custom BPF program IDs cleanly and ignores non-invoke lines", () => {
    const logs = [
      "Program log: Instruction: Swap",
      "Program CustomAmm11111111111111111111111111111119999 invoke [2]",
      "Program data: SGVsbG8=",
      "Program CustomAmm11111111111111111111111111111119999 success",
    ];

    expect(extractInvokedProgramsFromLogs(logs)).toEqual(["Cust…9999"]);
  });

  it("returns an empty array for empty or nullish logs", () => {
    expect(extractInvokedProgramsFromLogs([])).toEqual([]);
    expect(extractInvokedProgramsFromLogs(null)).toEqual([]);
    expect(extractInvokedProgramsFromLogs(undefined)).toEqual([]);
  });
});

describe("summarizeSimulationError", () => {
  it("returns null when rpcErr is null or undefined (successful simulation)", () => {
    expect(summarizeSimulationError(null, ["Program success"])).toBeNull();
    expect(summarizeSimulationError(undefined, [])).toBeNull();
  });

  it("summarizes InsufficientFunds from logs and SPL Token custom error 0x1", () => {
    const summaryFromLog = summarizeSimulationError(
      { InstructionError: [2, { Custom: 1 }] },
      [
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [2]",
        "Program log: Error: insufficient funds",
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1",
      ]
    );
    expect(summaryFromLog).toContain("InsufficientFunds");
    expect(summaryFromLog).toContain("0x1");

    const summaryFromErrOnly = summarizeSimulationError(
      { InstructionError: [2, { Custom: 1 }] },
      []
    );
    expect(summaryFromErrOnly).toContain("InsufficientFunds");
  });

  it("summarizes Jupiter slippage error 6001 and unknown custom codes cleanly", () => {
    const slippageSummary = summarizeSimulationError(
      { InstructionError: [1, { Custom: 6001 }] },
      []
    );
    expect(slippageSummary).toContain("SlippageToleranceExceeded");
    expect(slippageSummary).toContain("6001");

    const unknownCustom = summarizeSimulationError(
      { InstructionError: [3, { Custom: 7777 }] },
      []
    );
    expect(unknownCustom).toContain("Instruction #3");
    expect(unknownCustom).toContain("7777");
    expect(unknownCustom).toContain("0x1e61");
  });

  it("extracts AnchorError details from BPF logs and handles string errors", () => {
    const anchorSummary = summarizeSimulationError(
      { InstructionError: [2, { Custom: 6005 }] },
      [
        "Program log: AnchorError occurred. Error Code: StaleOraclePrice. Error Number: 6005. Error Message: Oracle price feed is stale.",
      ]
    );
    expect(anchorSummary).toContain("StaleOraclePrice");
    expect(anchorSummary).toContain("Oracle price feed is stale.");

    expect(summarizeSimulationError("AccountNotFound", [])).toContain(
      "AccountNotFound"
    );
  });
});

describe("JupiterSimulateRequestSchema and RPC helpers", () => {
  it("accepts valid public-dry-run and connected-wallet payloads", () => {
    const dryRun = JupiterSimulateRequestSchema.safeParse({
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
      amountRaw: "100000000",
    });
    expect(dryRun.success).toBe(true);
    if (dryRun.success) {
      expect(dryRun.data.slippageBps).toBe(50);
      expect(dryRun.data.userPublicKey).toBeUndefined();
    }

    const connected = JupiterSimulateRequestSchema.safeParse({
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
      amountRaw: 50_000_000,
      slippageBps: 100,
      userPublicKey: PUBLIC_DRY_RUN_SIGNER,
    });
    expect(connected.success).toBe(true);
    if (connected.success) {
      expect(connected.data.amountRaw).toBe("50000000");
      expect(connected.data.userPublicKey).toBe(PUBLIC_DRY_RUN_SIGNER);
    }
  });

  it("rejects invalid mints, identical mints, zero amount, and invalid pubkeys", () => {
    expect(
      JupiterSimulateRequestSchema.safeParse({
        inputMint: "not-a-valid-mint",
        outputMint: SOL_MINT,
        amountRaw: "1000000",
      }).success
    ).toBe(false);

    expect(
      JupiterSimulateRequestSchema.safeParse({
        inputMint: USDC_MINT,
        outputMint: USDC_MINT,
        amountRaw: "1000000",
      }).success
    ).toBe(false);

    expect(
      JupiterSimulateRequestSchema.safeParse({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        amountRaw: "0",
      }).success
    ).toBe(false);

    expect(
      JupiterSimulateRequestSchema.safeParse({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        amountRaw: "1000000",
        userPublicKey: "bad-key-0OIl",
      }).success
    ).toBe(false);
  });

  it("sanitizes RPC labels without leaking API keys and resolves deduplicated fallbacks", () => {
    expect(
      sanitizeRpcEndpointLabel(
        "https://mainnet.helius-rpc.com/?api-key=super-secret-token"
      )
    ).toBe("mainnet.helius-rpc.com");

    const candidates = resolveSolanaRpcCandidates("   ");
    expect(candidates).toEqual([
      "https://api.mainnet-beta.solana.com",
      "https://solana-rpc.publicnode.com",
    ]);

    const withCustom = resolveSolanaRpcCandidates(
      "https://solana-rpc.publicnode.com"
    );
    expect(withCustom).toEqual([
      "https://solana-rpc.publicnode.com",
      "https://api.mainnet-beta.solana.com",
    ]);
  });
});

describe("POST /api/jupiter-simulate invalid input guards (zero network)", () => {
  it("returns HTTP 400 with Cache-Control: no-store without invoking fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const badJsonReq = new NextRequest(
        "http://localhost:3000/api/jupiter-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{invalid-json",
        }
      );
      const badJsonRes = await POST(badJsonReq);
      expect(badJsonRes.status).toBe(400);
      expect(badJsonRes.headers.get("Cache-Control")).toBe("no-store");

      const sameMintReq = new NextRequest(
        "http://localhost:3000/api/jupiter-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: USDC_MINT,
            amountRaw: "1000000",
          }),
        }
      );
      const sameMintRes = await POST(sameMintReq);
      expect(sameMintRes.status).toBe(400);
      expect(sameMintRes.headers.get("Cache-Control")).toBe("no-store");

      const badAmountReq = new NextRequest(
        "http://localhost:3000/api/jupiter-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: SOL_MINT,
            amountRaw: "-500",
          }),
        }
      );
      const badAmountRes = await POST(badAmountReq);
      expect(badAmountRes.status).toBe(400);

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
