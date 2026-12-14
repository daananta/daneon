import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as simulateJupiter } from "@/app/api/jupiter-simulate/route";
import { POST as swap } from "@/app/api/jupiter-swap/route";
import { GET as pools } from "@/app/api/pools/route";
import { POST as simulate } from "@/app/api/protocol-simulate/route";
import { GET as intel } from "@/app/api/solana-intel/route";
import { GET as wallet } from "@/app/api/solana-wallet/route";
import { GET as compare } from "@/app/api/terminal/compare/route";
import { GET as crossIntel } from "@/app/api/terminal/cross-intel/route";
import { GET as poolFull } from "@/app/api/terminal/pool-full/route";
import * as gecko from "../coingecko";
import { sanitizeUpstreamError } from "../error-sanitize";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { GenUiAppSpecSchema, type GenUiAppSpec } from "../genui-engine";
import { tryApplyLocalGenUiPatch, type PinnedGenUiTarget } from "../genui/element-patch";
import { sanitizeProtocolTxError, simulateVersionedTxBase64 } from "../protocol-tx/rpc";
import { resetRateLimitStore } from "../rate-limit";
import * as chain from "../solana-onchain";
import { SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "../solana-assets";
import * as walletRpc from "../solana-wallet-rpc";
import { compileStrategyIR, recompileGenUiSpecForLocale, validateStrategyIR } from "../strategy-ir";
import { executionBinding, executionIssue } from "../strategy-ir/execution-availability";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";
import { JUP_MINT, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const rpcUrl = "https://mainnet.helius-rpc.com/?api-key=SECRET_123&trace=hidden";
const quote = {
  inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "1000000", outAmount: "10000000",
  otherAmountThreshold: "9950000", slippageBps: 50, priceImpactPct: "0.001",
  routePlan: [{ swapInfo: { label: "Orca" } }],
};
const intent = { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: quote.inAmount, slippageBps: 50 };

function post(path: string, body: object) {
  return new NextRequest("http://localhost/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("COINGECKO_API_KEY", "");
  vi.stubEnv("JUPITER_API_KEY", "");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected external request")));
  resetRateLimitStore();
  gecko.clearCoinGeckoCachesForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  gecko.clearCoinGeckoCachesForTest();
  resetRateLimitStore();
});

describe("upstream diagnostics", () => {
  it("retains the host, drops credentials and frames, and bounds public error text", () => {
    expect(sanitizeUpstreamError("https://mainnet.helius-rpc.com/?api-key=SECRET_123")).toBe("mainnet.helius-rpc.com");
    const message = sanitizeUpstreamError(new Error(
      "Failed " + rpcUrl + " wss://private/node token=A1 secret=B2 api_key=C3 auth=D4 password=E5 at f (/src/app:5:6)\nprivate"
    ));
    expect(message).toContain("mainnet.helius-rpc.com");
    expect(message).toContain("token=[redacted] secret=[redacted]");
    expect(message).not.toMatch(/https?:|wss?:|\?|SECRET_123|private|A1|B2|C3|D4|E5|\/src/);
    expect(sanitizeUpstreamError('Authorization: Bearer ABC "secret":"top secret"')).not.toMatch(/ABC|top secret/);
    expect(sanitizeUpstreamError("x".repeat(500))).toHaveLength(220);
    expect(sanitizeUpstreamError(null, "unavailable")).toBe("unavailable");
  });

  it("uses service-specific timeout text even for an AbortError with an empty message", () => {
    const abort = new DOMException("", "AbortError");
    expect(sanitizeUpstreamError(abort)).toBe("Upstream request timed out");
    expect(sanitizeUpstreamError(abort, "failed", "Price feed timed out")).toBe("Price feed timed out");
    expect(sanitizeProtocolTxError(abort, "failed")).toBe("Solana Mainnet RPC request timed out");
  });

  it.each(["throw", "json"])("redacts every copy of a Jupiter simulation RPC failure (%s)", async mode => {
    vi.stubEnv("SOLANA_RPC_URL", rpcUrl);
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/quote?")) return Response.json(quote);
      if (url.endsWith("/swap")) return Response.json({ swapTransaction: "fixture" });
      if (mode === "throw") throw new Error("Failed " + rpcUrl);
      return Response.json({ error: { code: -32000, message: "Failed " + rpcUrl } });
    });
    vi.stubGlobal("fetch", fetcher);
    const res = await simulateJupiter(post("jupiter-simulate", intent));
    expect(fetcher.mock.calls.some(([url]) => url === rpcUrl)).toBe(true);
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.error).toContain("mainnet.helius-rpc.com");
    expect(body.errSummary).toBe(body.error);
    expect(body.rpcErr.rpcFailure).toBe(body.error);
    expect(JSON.stringify(body)).not.toMatch(/api-key|SECRET_123|\?|trace=hidden/);
  });

  it("does not include unsanitized data alongside a sanitized RPC message", async () => {
    vi.stubGlobal("fetch", async () => Response.json({
      error: { code: -32602, message: "Failed " + rpcUrl, data: rpcUrl },
    }));
    const result = await simulateVersionedTxBase64({ txBase64: "fixture", targetProgramId: TOKEN_PROGRAM_ID });
    expect(result.rpcErr).toEqual({ code: -32602, message: "Failed mainnet.helius-rpc.com" });
    expect(JSON.stringify(result)).not.toContain("SECRET_123");
  });

  it.each(["quote", "swap"])("scrubs upstream %s errors from the swap builder", async stage => {
    vi.stubGlobal("fetch", async (url: string) => stage === "swap" && url.includes("/quote?")
      ? Response.json(quote) : Response.json({ error: "Failed " + rpcUrl }, { status: 400 }));
    const res = await swap(post("jupiter-swap", {
      ...intent, userPublicKey: JUP_MINT, expectedOutAmountRaw: quote.outAmount, minimumOutAmountRaw: quote.otherAmountThreshold,
    }));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ error: "Failed mainnet.helius-rpc.com" });
  });

  it("keeps wallet and degraded pool errors out of caches", async () => {
    vi.spyOn(walletRpc, "fetchSolanaWalletPortfolio").mockRejectedValue(new Error(rpcUrl));
    vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [SOL_POOL], source: "coingecko-pro", error: rpcUrl });
    const walletRes = await wallet(new NextRequest("http://localhost/api/solana-wallet?address=" + JUP_MINT));
    expect(walletRes.status).toBe(502);
    for (const res of [walletRes, await pools(new NextRequest("http://localhost/api/pools"))]) {
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.json()).error).toBe("mainnet.helius-rpc.com");
    }
  });

  it("sanitizes an upstream terminal failure before returning HTTP 502", async () => {
    vi.spyOn(gecko, "fetchJsonWithFallback").mockRejectedValue(new Error("Failure at " + rpcUrl));
    const res = await poolFull(new NextRequest("http://localhost/api/terminal/pool-full?pool=" + JUP_MINT));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "Failure at mainnet.helius-rpc.com" });
  });

  it("prevents caching invalid terminal and intel requests", async () => {
    for (const res of await Promise.all([
      intel(new NextRequest("http://localhost/api/solana-intel?mint=invalid")),
      intel(new NextRequest("http://localhost/api/solana-intel?mint=" + SOL_MINT + "&pool=invalid")),
      compare(new NextRequest("http://localhost/api/terminal/compare?symbols=!")),
      crossIntel(new NextRequest("http://localhost/api/terminal/cross-intel?mint=invalid")),
      poolFull(new NextRequest("http://localhost/api/terminal/pool-full?pool=invalid")),
    ])) {
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
});

function mockMint(ok: boolean) {
  return vi.spyOn(chain, "fetchSolanaMintOnChainIntel").mockImplementation(async mint => ({
    mint, ok, rpcStatus: ok ? "ok" : "error", tokenProgram: "spl-token",
    programOwner: ok ? TOKEN_PROGRAM_ID : null, decimals: 6, rawSupply: null, supplyUi: null,
    isInitialized: ok, mintAuthority: null, freezeAuthority: null, extensions: chain.parseToken2022Extensions([]),
    permanentDelegate: null, transferFeeBasisPoints: null, transferFeeBps: null, maximumFee: null,
    transferHook: null, mintCloseAuthority: null, top5SupplyPct: null, top10SupplyPct: null,
    largestAccounts: [], largestAccountsStatus: "unavailable", slot: 123, rpcHost: "test.invalid",
    error: null, fetchedAt: new Date().toISOString(),
  }));
}

describe("protocol simulation input and audit", () => {
  const audit = { protocol: "solana-audit", amountUsd: 0, outputMint: JUP_MINT };

  it("accepts a zero-dollar audit but never invents mint ownership after RPC failure", async () => {
    const read = mockMint(false);
    vi.stubGlobal("fetch", async () => Response.json({ data: { attributes: { address: JUP_MINT, symbol: "JUP" } } }));
    const res = await simulate(post("protocol-simulate", audit));
    expect(read).toHaveBeenCalledWith(JUP_MINT);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({
      ok: false, verifiedProgramId: null, verifiedProgramName: null, verifiedAccounts: [], auditVerdict: null,
    });
    expect(body.summaryEn).toMatch(/on-chain mint verification failed/i);
    expect(body.summaryVi).toMatch(/không thể xác minh mint/i);
  });

  it("keeps audit evidence empty and errors redacted if the mint lookup throws", async () => {
    vi.spyOn(chain, "fetchSolanaMintOnChainIntel").mockRejectedValue(new Error("Failed " + rpcUrl));
    vi.stubGlobal("fetch", async () => Response.json({ data: { attributes: { address: JUP_MINT } } }));
    const res = await simulate(post("protocol-simulate", audit));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({
      ok: false, verifiedProgramId: null, verifiedProgramName: null, verifiedAccounts: [],
      auditVerdict: null, warningEn: "Failed mainnet.helius-rpc.com",
    });
    expect(body.summaryEn).toMatch(/on-chain mint verification failed/i);
    expect(JSON.stringify(body)).not.toContain("SECRET_123");
  });

  it("retains verified mint ownership on a successful zero-dollar RPC read", async () => {
    mockMint(true);
    vi.stubGlobal("fetch", async () => Response.json({ data: { attributes: { address: JUP_MINT, symbol: "JUP" } } }));
    const res = await simulate(post("protocol-simulate", audit));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      verifiedProgramId: TOKEN_PROGRAM_ID, verifiedProgramName: "SPL Token",
      verifiedAccounts: [{ address: JUP_MINT, owner: TOKEN_PROGRAM_ID }], auditVerdict: { level: expect.any(String) },
    });
  });

  it.each([
    { collateralAmountUi: null }, { collateralAmountUi: "" }, { collateralAmountUi: false },
    { collateralAmountUi: 0 }, { collateralAmountUi: 1_000_000_001 }, { borrowAmountUsd: "2" },
    { borrowAmountUsd: null }, { borrowAmountUsd: false }, { borrowAmountUsd: 0 },
    { borrowAmountUsd: 100_000_001 }, { borrowOnly: "false" }, { borrowOnly: null },
  ])("rejects invalid borrow fields before fetching %j", async fields => {
    const res = await simulate(post("protocol-simulate", { protocol: "kamino", amountUsd: 500, ...fields }));
    expect(res.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not extend the audit exemption to negative amounts, swaps or zero repayments", async () => {
    for (const body of [
      { ...audit, amountUsd: -1 }, { protocol: "jupiter", amountUsd: 0.5 },
      { protocol: "kamino", amountUsd: 0, actionKind: "kamino-repay", inputMint: USDC_MINT },
    ]) expect((await simulate(post("protocol-simulate", body))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("mint identity and cached intel", () => {
  it("uses caller symbols for display only, including the first response and cache hits", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: { attributes: { address: JUP_MINT } } }));
    vi.stubGlobal("fetch", fetcher);
    const first = await gecko.fetchTokenSafetyAndTrades(JUP_MINT, "", "USDC");
    expect(first.symbol).toBe("USDC");
    expect(first.name).not.toBe("USDC");
    expect(first.verdict).not.toBe("High Risk");
    const second = await gecko.fetchTokenSafetyAndTrades(JUP_MINT, "");
    expect(second).toEqual({ ...first, symbol: "" });
    second.symbol = "changed";
    expect((await gecko.fetchTokenSafetyAndTrades(JUP_MINT, "", "SOL")).symbol).toBe("SOL");
    expect(fetcher).toHaveBeenCalledTimes(1);

    mockMint(true);
    const risk = vi.spyOn(chain, "evaluateUnifiedSolanaRisk");
    const res = await intel(new NextRequest("http://localhost/api/solana-intel?mint=" + JUP_MINT + "&symbol=USDC"));
    expect(risk).toHaveBeenCalledWith(expect.objectContaining({ mint: JUP_MINT }), expect.objectContaining({ symbol: "" }));
    const body = await res.json();
    expect(body.coingecko.symbol).toBe("USDC");
    expect(body.criticalAlerts).not.toContainEqual(expect.objectContaining({ title: "Token Impersonation Detected" }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses a matching provider's symbol for impersonation detection even with a different display hint", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: { attributes: { address: JUP_MINT, symbol: "USDC" } } }));
    const observed = await gecko.fetchTokenSafetyAndTrades(JUP_MINT, "", "JUP");
    expect(observed).toMatchObject({ symbol: "USDC", verdict: "High Risk" });
    expect(await gecko.fetchTokenSafetyAndTrades(JUP_MINT, "", "OTHER")).toEqual(observed);
  });
});

const pool = {
  ...SOL_POOL,
  clmmObservation: {
    source: "solana-rpc", slot: 55, venue: "orca", observedAt: Date.now(),
    address: SOL_POOL.address, baseMint: SOL_MINT, quoteMint: USDC_MINT,
  },
} as const;

function compiledSpec() {
  const ir = validateStrategyIR({
    mode: "strategy", locale: "en", horizonDays: 30, shockRange: { minPct: -30, maxPct: 40 },
    capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
    wantsBacktest90d: false, leverageAllowed: false,
    legs: [{ id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC",
      lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
  }).ir!;
  const { spec } = compileStrategyIR(ir, { pools: [pool], primaryPool: pool, risk: null, jupiter: null, volatility: null });
  spec.specId = "sim_test";
  expect(executionIssue(spec, pool)).toBeUndefined();
  return spec;
}

function patch(spec: GenUiAppSpec, target: Pick<PinnedGenUiTarget, "kind"> & Partial<PinnedGenUiTarget>, text: string) {
  return tryApplyLocalGenUiPatch(spec, {
    id: "target", label: "Target", shortTypeLabel: "Test", contextSnippet: "", ...target,
  }, text, pool, false);
}

describe("typed strategy execution", () => {
  it("denies a plan with intact steps but neither source nor wallet binding", () => {
    const spec = compiledSpec();
    expect(spec.executionSteps?.length).toBeGreaterThan(0);
    delete spec.strategySource;
    expect(spec.walletExecution).toBeUndefined();
    expect(executionIssue(spec, pool)).toBe("legacy");
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: {
        id: "legacy", kind: "genui-app", title: "SOL LP", poolAddress: pool.address,
        collapsed: false, params: { ...DEFAULT_NODE_PARAMS }, genUiApp: spec,
      },
      pool, prompt: "Buy SOL on Jupiter",
    });
    expect(flow.steps).toEqual([]);
  });

  it("round-trips all four presentation edits without changing execution evidence", () => {
    const original = compiledSpec();
    const chart = original.widgets.findIndex(w => w.type === "chart");
    const table = original.widgets.findIndex(w => w.type === "scenario-table");
    const tableWidget = original.widgets[table];
    if (tableWidget.type !== "scenario-table") throw new Error("Expected scenario table");
    let edited = original;
    for (const [target, comment] of [
      [{ kind: "input", inputKey: "capitalUsd" }, "Rename to My Capital"],
      [{ kind: "scenario-table", widgetIndex: table }, "Add -45% row"],
      [{ kind: "chart", widgetIndex: chart }, "Rename to Profit curve"],
      [{ kind: "chart", widgetIndex: chart }, "Expand X axis to ±70%"],
    ] as const) {
      const result = patch(edited, target, comment);
      if (!result.applied) throw new Error("Local edit rejected: " + comment);
      edited = result.nextSpec;
      expect(executionBinding(edited)).toBe(executionBinding(original));
      expect(executionIssue(edited, pool)).toBeUndefined();
    }
    expect(original.strategySource?.inputLabels).toBeUndefined();
    const saved = GenUiAppSpecSchema.parse(edited);
    expect(patch(saved, { kind: "chart", widgetIndex: chart }, "Expand X axis to ±70%")).toEqual({ applied: false });
    const translated = recompileGenUiSpecForLocale(saved, "vi");
    expect(translated.recompiled).toBe(true);
    for (const spec of [saved, translated.spec]) {
      expect(spec.specId).toBe(original.specId);
      expect(spec.strategySource).toMatchObject({
        planVersion: 2,
        inputLabels: { capitalUsd: "My Capital" },
        scenarioRows: { [tableWidget.rowVar]: expect.arrayContaining([-45]) },
        widgetTitles: { [chart]: "Profit curve" },
        chartRange: { [chart]: { xMin: -70, xMax: 70 } },
      });
      expect(spec.inputs.find(i => i.key === "capitalUsd")?.label).toBe("My Capital");
      expect(spec.widgets[table]).toMatchObject({ rowValues: expect.arrayContaining([-45]) });
      expect(spec.widgets[chart]).toMatchObject({ title: "Profit curve", xMin: -70, xMax: 70 });
      expect(spec.widgets[chart]).not.toHaveProperty("xMinFormula");
      expect(spec.widgets[chart]).not.toHaveProperty("xMaxFormula");
      expect(executionIssue(spec, pool)).toBeUndefined();
    }
  });

  it("keeps the chart overrides and spec ID when switching LP venue", () => {
    const spec = compiledSpec();
    const chart = spec.widgets.findIndex(w => w.type === "chart");
    const range = patch(spec, { kind: "chart", widgetIndex: chart }, "Expand X axis to ±70%");
    if (!range.applied) throw new Error("Expected a chart edit");
    const step = spec.executionSteps!.find(s => s.action === "lp")!;
    const changed = patch(range.nextSpec, { kind: "execution-step", stepId: step.id }, "Switch to Raydium");
    if (!changed.applied) throw new Error("Expected a venue switch");
    expect(changed.nextSpec.specId).toBe(spec.specId);
    expect(changed.nextSpec.strategySource?.chartRange).toEqual({ [chart]: { xMin: -70, xMax: 70 } });
    expect(changed.nextSpec.widgets[chart]).toMatchObject({ xMin: -70, xMax: 70 });
    expect(changed.nextSpec.executionSteps?.find(s => s.action === "lp")?.protocol).toBe("raydium");
    expect(step.protocol).toBe("orca");
  });

  it("escalates edits outside the v2 allowlist without mutating the original", () => {
    const spec = compiledSpec();
    const gauge = spec.widgets.push({ type: "gauge", label: "Range", min: 0, max: 100,
      valueFormula: "rangePct", format: "pct" }) - 1;
    const before = structuredClone(spec);
    const input = { kind: "input", inputKey: "capitalUsd" } as const;
    for (const text of ["Double max", "Set max to 9000", "Set min to 500", "Set step to 1", "Set default to 2000"]) {
      expect(patch(spec, input, text)).toEqual({ applied: false });
    }
    const table = spec.widgets.findIndex(w => w.type === "scenario-table");
    const widget = spec.widgets[table];
    if (widget.type !== "scenario-table") throw new Error("Expected scenario table");
    expect(patch(spec, { kind: "scenario-table", widgetIndex: table },
      "Remove column " + widget.columns[0].label)).toEqual({ applied: false });
    const kpi = { kind: "kpi-item", widgetIndex: spec.widgets.findIndex(w => w.type === "kpi-grid"), itemIndex: 0 } as const;
    expect(patch(spec, kpi, "Rename to My KPI")).toEqual({ applied: false });
    expect(patch(spec, kpi, "Remove this card")).toEqual({ applied: false });
    expect(patch(spec, { kind: "execution-step", stepId: spec.executionSteps![0].id }, "Rename to Trade")).toEqual({ applied: false });
    expect(patch(spec, { kind: "gauge", widgetIndex: gauge }, "Rename to Risk")).toEqual({ applied: false });
    expect(spec).toEqual(before);
  });
});
