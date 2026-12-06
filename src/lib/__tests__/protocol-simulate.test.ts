import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildProtocolDeepLink,
  computeClmmDepositPreview,
  EXECUTION_PROTOCOLS,
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
  ProtocolSimulateRequestSchema,
  resolveEffectiveMints,
} from "@/lib/protocol-simulate";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { POST } from "@/app/api/protocol-simulate/route";

const SAMPLE_ORCA_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const SAMPLE_METEORA_POOL = "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y";
const SAMPLE_SIGNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

describe("PROTOCOL_PROGRAM_IDS registry", () => {
  it("contains exact canonical Solana Mainnet program IDs for all 6 DeFi protocols", () => {
    expect(PROTOCOL_PROGRAM_IDS.jupiter.programId).toBe(
      "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
    );
    expect(PROTOCOL_PROGRAM_IDS.orca.programId).toBe(
      "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"
    );
    expect(PROTOCOL_PROGRAM_IDS.raydium.programId).toBe(
      "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"
    );
    expect(PROTOCOL_PROGRAM_IDS.meteora.programId).toBe(
      "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"
    );
    expect(PROTOCOL_PROGRAM_IDS.kamino.programId).toBe(
      "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD"
    );
    expect(PROTOCOL_PROGRAM_IDS.jito.programId).toBe(
      "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy"
    );

    for (const entry of Object.values(PROTOCOL_PROGRAM_IDS)) {
      expect(isValidSolanaPubkey(entry.programId)).toBe(true);
      expect(entry.appUrl.startsWith("https://")).toBe(true);
    }
    expect(isValidSolanaPubkey(JITOSOL_MINT)).toBe(true);
  });
});

describe("ProtocolSimulateRequestSchema validation", () => {
  it("accepts all 7 supported protocols with sane defaults and effective mint resolution", () => {
    for (const protocol of EXECUTION_PROTOCOLS) {
      const parsed = ProtocolSimulateRequestSchema.safeParse({
        protocol,
        amountUsd: 2_500,
      });
      expect(parsed.success, `Protocol ${protocol} failed validation`).toBe(true);
      if (parsed.success) {
        expect(parsed.data.amountUsd).toBe(2_500);
        expect(parsed.data.slippageBps).toBe(50);
        const mints = resolveEffectiveMints(parsed.data);
        expect(mints.inputMint).toBe(USDC_MINT);
        expect(mints.outputMint).toBe(
          protocol === "jito"
            ? JITOSOL_MINT
            : protocol === "reserve"
              ? USDC_MINT
              : SOL_MINT
        );
      }
    }

    const fullPayload = ProtocolSimulateRequestSchema.safeParse({
      protocol: "orca",
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
      outputSymbol: "SOL",
      poolAddress: SAMPLE_ORCA_POOL,
      amountUsd: 5_000,
      rangePct: 15,
      slippageBps: 75,
      userPublicKey: SAMPLE_SIGNER,
    });
    expect(fullPayload.success).toBe(true);
  });

  it("rejects unknown protocols, invalid pubkeys, and out-of-range numeric bounds", () => {
    expect(
      ProtocolSimulateRequestSchema.safeParse({
        protocol: "uniswap-v3",
        amountUsd: 1_000,
      }).success
    ).toBe(false);

    expect(
      ProtocolSimulateRequestSchema.safeParse({
        protocol: "jupiter",
        outputMint: "not-a-solana-pubkey",
        amountUsd: 1_000,
      }).success
    ).toBe(false);

    expect(
      ProtocolSimulateRequestSchema.safeParse({
        protocol: "orca",
        amountUsd: 0,
      }).success
    ).toBe(false);

    expect(
      ProtocolSimulateRequestSchema.safeParse({
        protocol: "orca",
        amountUsd: 5_000,
        rangePct: 99,
      }).success
    ).toBe(false);

    expect(
      ProtocolSimulateRequestSchema.safeParse({
        protocol: "kamino",
        amountUsd: 1_000,
        userPublicKey: "bad-key-0OIl",
      }).success
    ).toBe(false);
  });
});

describe("computeClmmDepositPreview exact Uniswap V3 conservation math", () => {
  it("conserves total value x0 * p0 + y0 === capitalUsd across ±5%, ±15%, ±30% ranges", () => {
    for (const [capital, spot, range] of [
      [5_000, 150, 15],
      [10_000, 57.25, 5],
      [2_000, 134.4, 30],
      [1_500, 0.000025, 20],
    ] as const) {
      const preview = computeClmmDepositPreview(capital, spot, range, "SOL", {
        poolVerifiedOnChain: true,
        poolOwnerProgram: "Orca Whirlpool",
      });

      expect(Number.isFinite(preview.lowerPriceUsd)).toBe(true);
      expect(Number.isFinite(preview.upperPriceUsd)).toBe(true);
      expect(preview.lowerPriceUsd).toBeLessThan(spot);
      expect(preview.upperPriceUsd).toBeGreaterThan(spot);
      expect(preview.baseTokenAmount).toBeGreaterThan(0);
      expect(preview.quoteUsdAmount).toBeGreaterThan(0);
      expect(preview.poolVerifiedOnChain).toBe(true);
      expect(preview.poolOwnerProgram).toBe("Orca Whirlpool");

      const totalValueUsd =
        preview.baseTokenAmount * spot + preview.quoteUsdAmount;
      expect(totalValueUsd).toBeCloseTo(capital, 2);

      // For symmetric ±r range at entry p0, geometric mean places slightly >50% in quote USD and <50% in base
      const baseValueUsd = preview.baseTokenAmount * spot;
      expect(preview.quoteUsdAmount).toBeGreaterThan(baseValueUsd);
    }
  });
});

describe("buildProtocolDeepLink", () => {
  it("generates accurate external deep links for all 7 protocols", () => {
    const jup = buildProtocolDeepLink("jupiter", {
      inputMint: USDC_MINT,
      outputMint: SOL_MINT,
    });
    expect(jup.url).toBe(`https://jup.ag/swap/${USDC_MINT}-${SOL_MINT}`);
    expect(jup.label).toBe("Jupiter");

    const meteora = buildProtocolDeepLink("meteora", {
      poolAddress: SAMPLE_METEORA_POOL,
    });
    expect(meteora.url).toBe(
      `https://app.meteora.ag/dlmm/${SAMPLE_METEORA_POOL}`
    );
    expect(meteora.label).toBe("Meteora");

    const orca = buildProtocolDeepLink("orca", { outputMint: SOL_MINT });
    expect(orca.url).toContain("https://www.orca.so/pools");
    expect(orca.label).toBe("Orca");

    const raydium = buildProtocolDeepLink("raydium", { outputMint: SOL_MINT });
    expect(raydium.url).toContain("https://raydium.io/liquidity-pools/");
    expect(raydium.label).toBe("Raydium");

    const kamino = buildProtocolDeepLink("kamino");
    expect(kamino.url).toBe("https://app.kamino.finance");
    expect(kamino.label).toBe("Kamino");

    const jito = buildProtocolDeepLink("jito");
    expect(jito.url).toBe("https://www.jito.network/staking/");
    expect(jito.label).toBe("Jito");

    const audit = buildProtocolDeepLink("solana-audit", {
      outputMint: SOL_MINT,
    });
    expect(audit.url).toBe(`https://solscan.io/token/${SOL_MINT}`);
    expect(audit.label).toBe("Solscan");
  });
});

describe("POST /api/protocol-simulate invalid input guards (zero network)", () => {
  it("returns HTTP 400 with Cache-Control: no-store without invoking fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const badJsonReq = new NextRequest(
        "http://localhost:3000/api/protocol-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{bad-json",
        }
      );
      const badJsonRes = await POST(badJsonReq);
      expect(badJsonRes.status).toBe(400);
      expect(badJsonRes.headers.get("Cache-Control")).toBe("no-store");

      const badProtocolReq = new NextRequest(
        "http://localhost:3000/api/protocol-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ protocol: "invalid-dex", amountUsd: 1_000 }),
        }
      );
      const badProtocolRes = await POST(badProtocolReq);
      expect(badProtocolRes.status).toBe(400);
      expect(badProtocolRes.headers.get("Cache-Control")).toBe("no-store");

      const sameMintJupReq = new NextRequest(
        "http://localhost:3000/api/protocol-simulate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: "jupiter",
            inputMint: USDC_MINT,
            outputMint: USDC_MINT,
            amountUsd: 1_000,
          }),
        }
      );
      const sameMintJupRes = await POST(sameMintJupReq);
      expect(sameMintJupRes.status).toBe(400);

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("maps Token-2022 PAXG (5GgRA...) to 6 decimals so 1_062_500 raw atoms === 1.0625 PAXG (never 0.010625)", async () => {
    const PAXG_T2022_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
    expect(KNOWN_MINT_DECIMALS[PAXG_T2022_MINT]).toBe(6);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              outAmount: "1062500",
              priceImpactPct: "0.0025",
              routePlan: [{ swapInfo: { label: "Meteora DLMM" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(
            JSON.stringify({ swapTransaction: "AQAAAA==" }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        // Solana RPC getAccountInfo (live 6 decimals) & simulateTransaction
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 477_768_255 },
              value: {
                err: null,
                unitsConsumed: 155_000,
                logs: [
                  "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
                  "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 success",
                ],
                owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                data: {
                  parsed: {
                    info: {
                      decimals: 6,
                      supply: "1000000000000",
                      isInitialized: true,
                      mintAuthority: null,
                      freezeAuthority: null,
                    },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/protocol-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          protocol: "jupiter",
          outputMint: PAXG_T2022_MINT,
          outputSymbol: "PAXG",
          amountUsd: 4_000,
        }),
      });
      const res = await POST(req);
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.outAmountUi).toBeCloseTo(1.0625, 4);
      expect(json.outAmountUi).not.toBeCloseTo(0.010625, 4);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("never injects unexecuted protocol names into programsInvoked across orca/raydium/meteora/kamino/jito and reports honest verifiedAccounts", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              outAmount: "5000000000",
              priceImpactPct: "0.0012",
              routePlan: [{ swapInfo: { label: "Jupiter Direct" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(
            JSON.stringify({ swapTransaction: "AQAAAA==" }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("simulateTransaction")) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_100_000 },
                value: {
                  err: null,
                  unitsConsumed: 120_000,
                  logs: [
                    "Program ComputeBudget111111111111111111111111111111 invoke [1]",
                    "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
                    "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 success",
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        // getAccountInfo (executable program + pool account)
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 480_100_000 },
              value: {
                executable: true,
                owner: PROTOCOL_PROGRAM_IDS.orca.programId,
                lamports: 1_000_000,
                data: ["", "base64"],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const cases = [
        { protocol: "orca", forbidden: "Orca Whirlpool" },
        { protocol: "raydium", forbidden: "Raydium CLMM" },
        { protocol: "meteora", forbidden: "Meteora DLMM" },
        { protocol: "kamino", forbidden: "Kamino Lend" },
        { protocol: "jito", forbidden: "Jito Stake Pool" },
      ] as const;

      for (const tc of cases) {
        const req = new NextRequest("http://localhost:3000/api/protocol-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: tc.protocol,
            poolAddress: SAMPLE_ORCA_POOL,
            amountUsd: 1_000,
            rangePct: 15,
          }),
        });
        const res = await POST(req);
        const json = await res.json();
        expect(res.status, `protocol ${tc.protocol}`).toBe(200);
        expect(json.ok).toBe(true);
        // Must ONLY contain programs actually invoked in simulateTransaction BPF logs!
        expect(json.programsInvoked).toContain("Jupiter v6");
        expect(json.programsInvoked).not.toContain(tc.forbidden);
        expect(Array.isArray(json.verifiedAccounts)).toBe(true);
        expect(json.verifiedAccounts.length).toBeGreaterThanOrEqual(1);
        expect(json.verificationScope).toBe("account-verify-plus-swap-sim");
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("converts non-USDC inputMint (SOL) using live Jupiter USD pricing instead of 10^6 USDC scaling", async () => {
    const quoteUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          quoteUrls.push(url);
          // First quote: USDC (150_000_000) -> SOL = 1.5 SOL (1_500_000_000 lamports)
          if (url.includes(`inputMint=${USDC_MINT}`) && url.includes(`outputMint=${SOL_MINT}`)) {
            return new Response(
              JSON.stringify({
                outAmount: "1500000000",
                priceImpactPct: "0.0005",
                routePlan: [{ swapInfo: { label: "Orca" } }],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify({
              outAmount: "150000000",
              priceImpactPct: "0.001",
              routePlan: [{ swapInfo: { label: "Orca" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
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
              context: { slot: 480_200_000 },
              value: {
                err: null,
                unitsConsumed: 95_000,
                logs: ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]"],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/protocol-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          protocol: "jupiter",
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          outputSymbol: "USDC",
          amountUsd: 150,
        }),
      });
      const res = await POST(req);
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      // Final swap quote must send 1_500_000_000 lamports (1.5 SOL), NOT 150_000_000 (0.15 SOL)!
      expect(
        quoteUrls.some(
          (u) => u.includes(`inputMint=${SOL_MINT}`) && u.includes("amount=1500000000")
        )
      ).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
