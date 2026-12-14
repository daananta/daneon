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
import { POST as swapPost } from "@/app/api/jupiter-swap/route";
import { GET as confirmGet } from "@/app/api/solana-confirm/route";
import { GET as walletGet } from "@/app/api/solana-wallet/route";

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

  it("simulates exact full $500 USDC order with ZERO $50 downscaling, forwards priorityFeeTier/jitoMev, and flags signerBalanceLimited accurately", async () => {
    const quoteUrls: string[] = [];
    const swapBodies: Array<Record<string, unknown>> = [];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          quoteUrls.push(url);
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "500000000",
              slippageBps: 50, otherAmountThreshold: "4975000000", outAmount: "5000000000",
              priceImpactPct: "0.002",
              routePlan: [{ swapInfo: { label: "Orca Whirlpool" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          if (typeof init?.body === "string") {
            swapBodies.push(JSON.parse(init.body));
          }
          return new Response(
            JSON.stringify({ swapTransaction: "AQAAAA==" }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 480_300_000 },
              value: {
                err: null,
                unitsConsumed: 142_000,
                logs: [
                  "Program ComputeBudget111111111111111111111111111111 invoke [1]",
                  "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          amountRaw: "500000000", // $500 USDC — previously silently downscaled to $50 (50000000)!
          slippageBps: 50,
          priorityFeeTier: "turbo",
          jitoMev: true,
        }),
      });
      const res = await POST(req);
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.isDownscaledDryRun).toBe(false);
      expect(json.simulatedAmountRaw).toBe("500000000");
      expect(json.signerBalanceLimited).toBe(false);
      expect(quoteUrls).toHaveLength(1);
      expect(quoteUrls[0]).toContain("amount=500000000");
      expect(quoteUrls[0]).not.toContain("amount=50000000&");
      expect(swapBodies[0]?.prioritizationFeeLamports).toEqual({
        jitoTipLamports: 1_000_000,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("distinguishes public-dry-run signerBalanceLimited (SPL 0x1 with real JUP6 CPI) from missing-CPI logs and slippage failure (6001)", async () => {
    let customCode = 1;
    let simLogs: string[] = [
      "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
      "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [2]",
      "Program log: Error: insufficient funds",
      "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1",
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", outputMint: USDC_MINT,
              inAmount: "10000000", outAmount: "1000000", otherAmountThreshold: "995000", slippageBps: 50,
              priceImpactPct: "0.01", routePlan: [{ swapInfo: { label: "Orca" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(JSON.stringify({ swapTransaction: "AQAAAA==" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 480_300_010 },
              value: {
                err: { InstructionError: [2, { Custom: customCode }] },
                unitsConsumed: 50_000,
                logs: simLogs,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      customCode = 1;
      const r1 = await POST(
        new NextRequest("http://localhost:3000/api/jupiter-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
            outputMint: USDC_MINT,
            amountRaw: "10000000",
          }),
        })
      );
      const j1 = await r1.json();
      expect(j1.ok).toBe(false);
      expect(j1.targetProgramInvoked).toBe(true);
      expect(j1.signerBalanceLimited).toBe(true);

      // Missing Jupiter v6 CPI in logs MUST NOT set signerBalanceLimited=true
      simLogs = [];
      const rNoCpi = await POST(
        new NextRequest("http://localhost:3000/api/jupiter-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
            outputMint: USDC_MINT,
            amountRaw: "10000000",
          }),
        })
      );
      const jNoCpi = await rNoCpi.json();
      expect(jNoCpi.ok).toBe(false);
      expect(jNoCpi.targetProgramInvoked).toBe(false);
      expect(jNoCpi.signerBalanceLimited).toBe(false);

      customCode = 6001;
      simLogs = [
        "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
        "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771",
      ];
      const r2 = await POST(
        new NextRequest("http://localhost:3000/api/jupiter-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
            outputMint: USDC_MINT,
            amountRaw: "10000000",
          }),
        })
      );
      const j2 = await r2.json();
      expect(j2.ok).toBe(false);
      expect(j2.signerBalanceLimited).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Live Wallet safety routes: /api/jupiter-swap guard, /api/solana-confirm & .sol SNS resolution", () => {
  it("blocks impersonator token swaps on POST /api/jupiter-swap with HTTP 403 even when riskOverrideConfirmed is true", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const blocked = await swapPost(
        new NextRequest("http://localhost:3000/api/jupiter-swap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: "FakeUsdtScamMint111111111111111111111111111",
            outputSymbol: "USDT",
            riskOverrideConfirmed: true,
            amountRaw: "100000000",
            userPublicKey: PUBLIC_DRY_RUN_SIGNER,
          }),
        })
      );
      expect(blocked.status).toBe(403);
      const body = await blocked.json();
      expect(body.code).toBe("DANGER_RISK_CONFIRM_REQUIRED");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("validates signatures and returns live confirmation status on GET /api/solana-confirm", async () => {
    const badRes = await confirmGet(
      new NextRequest("http://localhost:3000/api/solana-confirm?signature=bad")
    );
    expect(badRes.status).toBe(400);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            context: { slot: 480_400_000 },
            value: [
              {
                slot: 480_399_998,
                confirmations: 2,
                err: null,
                confirmationStatus: "confirmed",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    try {
      const validSig = "5".repeat(88);
      const okRes = await confirmGet(
        new NextRequest(
          `http://localhost:3000/api/solana-confirm?signature=${validSig}`
        )
      );
      expect(okRes.status).toBe(200);
      const json = await okRes.json();
      expect(json.status).toBe("confirmed");
      expect(json.confirmationStatus).toBe("confirmed");
      expect(json.slot).toBe(480_399_998);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("resolves .sol SNS domain (toly.sol) on GET /api/solana-wallet without rejecting as invalid base58", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("getBalance")) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: 1_500_000_000 } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (bodyText.includes("getTokenAccountsByOwner")) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: [] } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("coingecko") || url.includes("geckoterminal") || url.includes("jup.ag")) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

    try {
      const res = await walletGet(
        new NextRequest("http://localhost:3000/api/solana-wallet?address=toly.sol")
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.address).toBe("86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY");
      expect(json.snsDomain).toBe("toly.sol");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("resolves arbitrary .sol domains (e.g. bonfida.sol) directly on-chain via Solana RPC NameRegistry PDA and returns 404 when unregistered", async () => {
    const { PublicKey } = await import("@solana/web3.js");
    const expectedOwner = "Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v";
    const registryBuf = Buffer.alloc(96);
    Buffer.from(new PublicKey(expectedOwner).toBytes()).copy(registryBuf, 32);
    const registryB64 = registryBuf.toString("base64");

    let returnNullAccount = false;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("getAccountInfo")) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_500_000 },
                value: returnNullAccount
                  ? null
                  : {
                      data: [registryB64, "base64"],
                      executable: false,
                      lamports: 1_500_000,
                      owner: "namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX",
                    },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (bodyText.includes("getBalance")) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: 2_000_000_000 } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (bodyText.includes("getTokenAccountsByOwner")) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: [] } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("coingecko") || url.includes("geckoterminal") || url.includes("jup.ag")) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

    try {
      const okRes = await walletGet(
        new NextRequest("http://localhost:3000/api/solana-wallet?address=bonfida.sol")
      );
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson.address).toBe(expectedOwner);
      expect(okJson.snsDomain).toBe("bonfida.sol");

      returnNullAccount = true;
      const missRes = await walletGet(
        new NextRequest("http://localhost:3000/api/solana-wallet?address=nonexistent99999.sol")
      );
      expect(missRes.status).toBe(404);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
