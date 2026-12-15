// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { ExecutionPipelineRunner, type ExecutionPipelineRunnerProps } from "@/panels/execution/ExecutionFlowPanel";
import { GenUiPanel } from "@/panels/genui/GenUiPanel";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import { settleDemoStep } from "../demo/settle";
import { buildExecutionFlowFromGenUi, type ExecutionStepSpec } from "../execution-flow";
import { buildWalletSurgerySpec } from "../genui/presets/wallet-surgery";
import type { GatheredEvidence } from "../genui/types";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { createInitialPaperWallet, depositDemoSol, loadDemoSnapshot } from "../paper-wallet";
import { JITOSOL_MINT, PROTOCOL_PROGRAM_IDS, type ProtocolSimulateResponse } from "../protocol-simulate";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "../solana-assets";
import type { WalletSurgeryReport } from "../solana-wallet-surgery";
import { compileStrategyIR, validateStrategyIR } from "../strategy-ir";
import { applyStepUpdateToStrategyRun, buildInitialStrategyRun } from "../strategy-runs";
import type { SolanaPool } from "../types";
import { walletLedger } from "../wallet-ledger";
import { demoLocks } from "./helpers/demo-locks";
import { PAXG_POOL, SOL_POOL, WIF_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

vi.mock("@/lib/live-tick-hub", () => ({
  getMintTickSnapshot: () => ({ priceUsd: null }),
  useLiveMintPrices: () => ({}),
  useLiveMintTick: () => ({ priceUsd: null }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

let client: QueryClient;
const fetchMock = vi.fn<typeof fetch>();
const button = (id: string) => screen.getByTestId<HTMLButtonElement>(id);

function freshPool(pool: SolanaPool, overrides: Partial<SolanaPool> = {}): SolanaPool {
  return {
    ...pool,
    observation: { source: "coingecko-pro", observedAt: Date.now() },
    ...overrides,
  };
}

const baseSim = {
  slot: 42,
  unitsConsumed: 300,
  priceImpactPct: 0.05,
  outAmountUi: null,
  outSymbol: null,
  logs: [],
  routeLabels: ["Orca"],
  verifiedAccounts: [],
  programsInvoked: [],
  verifiedProgramId: null,
  verifiedProgramName: null,
  summaryVi: "",
  summaryEn: "",
  warningVi: null,
  warningEn: null,
  deepLinkUrl: "",
  deepLinkLabel: "",
  solscanUrl: "",
  latencyMs: 1,
  simulatedSigner: PUBLIC_DRY_RUN_SIGNER,
  rpcEndpointLabel: "fixture",
};

function auditOk(): Response {
  return Response.json({
    ...baseSim,
    ok: true,
    protocol: "solana-audit",
    protocolLabel: "Audit",
    verificationScope: "onchain-audit",
    simulationMode: "rpc-verify",
    simulatedSigner: "",
    auditVerdict: {
      level: "safe",
      passedCount: 4,
      failedCount: 0,
      totalCount: 4,
      warnCount: 0,
      checks: [{ id: "mint", status: "pass", labelEn: "Mint", labelVi: "Mint", detailEn: "", detailVi: "" }],
      maxLossUsd: 0,
      effectiveSlippagePct: 0,
    },
  } satisfies ProtocolSimulateResponse);
}

function jupiterSim(params: {
  inputMint: string;
  outputMint: string;
  inAmountUi: number;
  outAmountUi: number;
  outSymbol: string;
}): Response {
  return Response.json({
    ...baseSim,
    ok: true,
    protocol: "jupiter",
    protocolLabel: "Jupiter",
    simulationMode: "public-dry-run",
    verificationScope: "bpf-tx-simulation",
    programIdsInvoked: [PROTOCOL_PROGRAM_IDS.jupiter.programId],
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inputDecimals: KNOWN_MINT_DECIMALS[params.inputMint] ?? 6,
    outputDecimals: KNOWN_MINT_DECIMALS[params.outputMint] ?? 6,
    inAmountUi: params.inAmountUi,
    outAmountUi: params.outAmountUi,
    outSymbol: params.outSymbol,
  } satisfies ProtocolSimulateResponse);
}

function jitoSim(inAmountUi: number, outAmountUi: number): Response {
  return Response.json({
    ...baseSim,
    ok: true,
    protocol: "jito",
    protocolLabel: "Jito",
    simulationMode: "public-dry-run",
    verificationScope: "bpf-tx-simulation",
    programIdsInvoked: [PROTOCOL_PROGRAM_IDS.jito.programId],
    inputMint: SOL_MINT,
    outputMint: JITOSOL_MINT,
    inputDecimals: 9,
    outputDecimals: 9,
    inAmountUi,
    outAmountUi,
    outSymbol: "jitoSOL",
  } satisfies ProtocolSimulateResponse);
}

function renderRunner(props: ExecutionPipelineRunnerProps) {
  return render(
    createElement(
      LanguageProvider,
      null,
      createElement(QueryClientProvider, { client }, createElement(ExecutionPipelineRunner, props)),
    ),
  );
}

beforeEach(() => {
  demoLocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected fetch"));
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
  useWorkbenchStore.setState({
    ...loadDemoSnapshot(),
    tradingMode: "demo",
    pools: [freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 }), freshPool(WIF_POOL, { priceUsd: 2, quotePriceUsd: 1 }), freshPool(PAXG_POOL, { priceUsd: 3000, quotePriceUsd: 1 })],
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

describe("Audit Batch 2 UI/Runner Integration (B04–B09)", () => {
  it("B04: pins demoPlan on Step 1 audit so dragging slider 100 -> 1300 cannot reuse 100 audit for 1300 buy (including remount and unpinned legacy resume)", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const { evidence } = solAuditFixture(sol, 100, Date.now());
    const { ir } = validateStrategyIR({
      mode: "token-audit",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 100, symbol: "USDC", denomination: "usd" },
      legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 2000 },
    });

    const makeProps = (capitalUsd: number): ExecutionPipelineRunnerProps => {
      const node: WhiteboardNodeItem = {
        id: "node_b04",
        title: "Audit SOL",
        kind: "genui-app",
        poolAddress: sol.address,
        collapsed: false,
        params: { ...DEFAULT_NODE_PARAMS },
        genUiApp: spec,
        genUiValues: { capitalUsd },
      };
      const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });
      return { config, linkedGenUiNode: node, resolvedPool: sol };
    };

    const requests: Array<{ protocol: string; amountUsd: number; inputAmountUi?: number }> = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        protocol: string;
        amountUsd: number;
        inputAmountUi?: number;
      };
      requests.push(body);
      if (body.protocol === "solana-audit") return auditOk();
      const inAmt = body.inputAmountUi ?? body.amountUsd;
      return jupiterSim({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        inAmountUi: inAmt,
        outAmountUi: inAmt / 100,
        outSymbol: "SOL",
      });
    });

    const view = renderRunner(makeProps(100));
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ protocol: "solana-audit", amountUsd: 100 });
    // Active run must ALREADY have demoPlan pinned at 100 right after Step 1 audit
    const runAfterAudit = useWorkbenchStore.getState().strategyRuns[0];
    expect(runAfterAudit?.demoPlan?.map((p) => p.sizing.amountUsd)).toEqual([100, 100]);

    // Drag slider to 1300 AND remount runner
    view.unmount();
    renderRunner(makeProps(1300));

    // Clicking Step 2 after remount with slider=1300 MUST execute at pinned 100, NEVER 1300
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ protocol: "jupiter", amountUsd: 100 });
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(1900);
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).not.toBe(700);
    expect(useWorkbenchStore.getState().strategyRuns[0]?.demoPlan?.map((p) => p.sizing.amountUsd)).toEqual([100, 100]);

    // Also verify a legacy unpinned run (audit executed at 100, demoPlan undefined) blocks Step 2 when slider is 1300
    cleanup();
    const legacyProps = makeProps(1300);
    const legacyRunBase = buildInitialStrategyRun({
      id: "legacy_unpinned_audit",
      config: makeProps(100).config,
      resolvedAmounts: {},
      executionMode: "step-by-step",
      tradingMode: "demo",
      entryPriceUsd: 100,
    });
    const legacyRun = applyStepUpdateToStrategyRun(legacyRunBase, legacyProps.config.steps[0].id, {
      state: "executed",
      amountUsd: 100,
    });
    delete legacyRun.demoPlan;
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 2000 },
      strategyRuns: [legacyRun],
    });
    renderRunner(legacyProps);
    expect(button("exec-run-step-2").disabled).toBe(true);
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(2000);

    // Also verify dry-run (unpinned) audit state is invalidated when slider changes 100 -> 1300
    cleanup();
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 2000 },
      strategyRuns: [],
    });
    const dryView = renderRunner(makeProps(100));
    fireEvent.click(button("exec-step-menu-1"));
    await act(async () => {
      fireEvent.click(button("exec-sim-step-1"));
    });
    expect(screen.getByTestId("exec-step-status-1").textContent).toMatch(/Safe|An toàn/i);
    dryView.rerender(
      createElement(
        LanguageProvider,
        null,
        createElement(QueryClientProvider, { client }, createElement(ExecutionPipelineRunner, makeProps(1300))),
      ),
    );
    expect(screen.queryByTestId("exec-step-status-1")).toBeNull();
  });

  it.each([1.004, 0.99864])(
    "B05 UI: capital {amount:1000, symbol:'USDC', denomination:'token'} at USDC = %s spends exactly 1000 USDC (wallet 2000 -> 1000)",
    async (usdcPriceUsd) => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: usdcPriceUsd });
    const { evidence } = solAuditFixture(sol, 1000, Date.now());
    const { ir } = validateStrategyIR({
      mode: "token-audit",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 1000, symbol: "USDC", denomination: "token" },
      legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 2000 },
    });

    const node: WhiteboardNodeItem = {
      id: "node_b05_ui",
      title: "Token USDC Audit",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });

    const bodies: Array<{ protocol: string; amountUsd: number; inputAmountUi?: number }> = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        protocol: string;
        amountUsd: number;
        inputAmountUi?: number;
      };
      bodies.push(body);
      if (body.protocol === "solana-audit") return auditOk();
      const inAmt = body.inputAmountUi ?? body.amountUsd;
      return jupiterSim({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        inAmountUi: inAmt,
        outAmountUi: 10.04,
        outSymbol: "SOL",
      });
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ protocol: "solana-audit", inputAmountUi: 1000 });
    expect(bodies[1]).toMatchObject({ protocol: "jupiter", inputAmountUi: 1000 });
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(1000);
  });

  it("B06 UI: audit 100.125 USDC pins & spends exact 100.125 (wallet 2000 -> 1899.875)", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const { evidence } = solAuditFixture(sol, 100.125, Date.now());
    const { ir } = validateStrategyIR({
      mode: "token-audit",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 100.125, symbol: "USDC", denomination: "usd" },
      legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 2000 },
    });
    const node: WhiteboardNodeItem = {
      id: "node_b06_ui",
      title: "Audit 100.125",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });

    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { protocol: string; amountUsd: number };
      if (body.protocol === "solana-audit") return auditOk();
      return jupiterSim({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        inAmountUi: body.amountUsd,
        outAmountUi: 1.00125,
        outSymbol: "SOL",
      });
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });

    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(1899.875);
  });

  it("B07 UI: wallet with 2 SOL swaps 2 SOL -> 100 WIF through compiler -> ExecutionPipelineRunner -> settlement", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const wif = freshPool(WIF_POOL, { priceUsd: 2, quotePriceUsd: 1 });
    const evidence: GatheredEvidence = {
      pools: [sol, wif],
      primaryPool: wif,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 2, symbol: "SOL", denomination: "token" },
      legs: [{ id: "wif", kind: "spot", asset: "WIF", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: depositDemoSol(createInitialPaperWallet(), 2, sol),
    });

    const node: WhiteboardNodeItem = {
      id: "node_b07_ui",
      title: "2 SOL -> WIF",
      kind: "genui-app",
      poolAddress: wif.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: wif, allPools: [sol, wif], isVi: false });

    const bodies: Array<{ protocol: string; inputAmountUi?: number }> = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { protocol: string; inputAmountUi?: number };
      bodies.push(body);
      if (body.protocol === "solana-audit") return auditOk();
      return jupiterSim({
        inputMint: SOL_MINT,
        outputMint: wif.baseMint,
        inAmountUi: body.inputAmountUi ?? 2,
        outAmountUi: 100,
        outSymbol: "WIF",
      });
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: wif });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });

    expect(bodies[1]).toMatchObject({ protocol: "jupiter", inputAmountUi: 2 });
    expect(useWorkbenchStore.getState().paperWallet.positions[SOL_MINT]).toBeUndefined();
    expect(useWorkbenchStore.getState().paperWallet.positions[wif.baseMint]?.amount).toBe(100);
  });

  it("B07 UI chained: 1000 USDC -> 9.95 SOL -> 100% SOL to WIF propagates exact 9.95 SOL through ExecutionPipelineRunner", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const wif = freshPool(WIF_POOL, { priceUsd: 2, quotePriceUsd: 1 });
    const evidence: GatheredEvidence = {
      pools: [sol, wif],
      primaryPool: sol,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 1000, symbol: "USDC", denomination: "usd" },
      legs: [
        { id: "buy_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "swap_wif", kind: "spot", asset: "WIF", funding: { source: "leg", legId: "buy_sol", sharePct: 100 } },
      ],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 1000 },
    });

    const node: WhiteboardNodeItem = {
      id: "node_b07_chain_ui",
      title: "USDC -> SOL -> WIF",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol, wif], isVi: false });

    const bodies: Array<{ protocol: string; inputMint?: string; outputMint?: string; inputAmountUi?: number }> = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (!String(url).includes("/api/protocol-simulate")) return Response.json({ pools: [] });
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        protocol: string;
        inputMint?: string;
        outputMint?: string;
        inputAmountUi?: number;
      };
      bodies.push(body);
      if (body.protocol === "solana-audit") return auditOk();
      if (body.inputMint === USDC_MINT) {
        return jupiterSim({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          inAmountUi: 1000,
          outAmountUi: 9.95,
          outSymbol: "SOL",
        });
      }
      const inSol = body.inputAmountUi ?? 0;
      return jupiterSim({
        inputMint: SOL_MINT,
        outputMint: wif.baseMint,
        inAmountUi: inSol,
        outAmountUi: Number((inSol * 50).toFixed(6)),
        outSymbol: "WIF",
      });
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-3"));
    });

    expect(bodies[2]).toMatchObject({ protocol: "jupiter", inputMint: SOL_MINT, outputMint: wif.baseMint, inputAmountUi: 9.95 });
    expect(screen.getByTestId("exec-step-status-3").textContent).toContain("Executed");
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(0);
    expect(useWorkbenchStore.getState().paperWallet.positions[SOL_MINT]).toBeUndefined();
    expect(useWorkbenchStore.getState().paperWallet.positions[wif.baseMint]?.amount).toBe(497.5);
  });

  it("B08 UI: 1000 USDC -> 9.99 SOL Jupiter fill feeds exact 9.99 SOL into Jito stake step without failing", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const evidence: GatheredEvidence = {
      pools: [sol],
      primaryPool: sol,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const { ir } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 1000, symbol: "USDC", denomination: "usd" },
      legs: [
        {
          id: "stake",
          kind: "stake",
          protocol: "jito",
          inputAsset: "SOL",
          outputAsset: "jitoSOL",
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    });
    const { spec } = compileStrategyIR(ir!, evidence);
    useWorkbenchStore.setState({
      paperWallet: { ...createInitialPaperWallet(), usdcBalance: 1000 },
    });

    const node: WhiteboardNodeItem = {
      id: "node_b08_ui",
      title: "Buy & Stake",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol], isVi: false });

    const bodies: Array<{ protocol: string; inputAmountUi?: number; amountUsd?: number }> = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (!String(url).includes("/api/protocol-simulate")) {
        return Response.json({ pools: [] });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        protocol: string;
        inputAmountUi?: number;
        amountUsd?: number;
      };
      bodies.push(body);
      if (body.protocol === "solana-audit") return auditOk();
      if (body.protocol === "jupiter") {
        return jupiterSim({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          inAmountUi: 1000,
          outAmountUi: 9.99,
          outSymbol: "SOL",
        });
      }
      // Server simulates Jito stake using inputAmountUi if provided, else amountUsd / 100 (= 10)
      const inSol = body.inputAmountUi ?? (body.amountUsd ?? 1000) / 100;
      return jitoSim(inSol, Number((inSol * 0.85).toFixed(9)));
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-3"));
    });

    expect(bodies[2]).toMatchObject({ protocol: "jito", inputAmountUi: 9.99 });
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(0);
    expect(useWorkbenchStore.getState().paperWallet.positions[SOL_MINT]).toBeUndefined();
    expect(useWorkbenchStore.getState().paperWallet.positions[JITOSOL_MINT]?.amount).toBe(8.4915);
  });

  it("B09 UI: old Wallet Surgery plan refuses execution in both GenUiPanel and ExecutionPipelineRunner after another run supplies 100 USDC to Kamino", async () => {
    const sol = freshPool(SOL_POOL, { priceUsd: 100, quotePriceUsd: 1 });
    const paxg = freshPool(PAXG_POOL, { priceUsd: 3000, quotePriceUsd: 1 });
    const ts = new Date().toISOString();
    const holding = {
      mint: USDC_MINT,
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      amount: 1000,
      priceUsd: 1,
      valueUsd: 1000,
      tokenProgram: "spl-token" as const,
    };
    const portfolio = {
      address: "DemoWallet1111111111111111111111111111111111",
      solBalance: 0,
      solPriceUsd: 100,
      totalValueUsd: 1000,
      tokenCount: 1,
      token2022Count: 0,
      rpcSource: "demo-paper-wallet",
      fetchedAt: ts,
      holdings: [holding],
      defiPositions: [],
    };
    const report: WalletSurgeryReport = {
      ...portfolio,
      label: "Demo",
      source: "demo-wallet",
      ledger: walletLedger(portfolio),
      riskyBeforeUsd: 0,
      goldBeforeUsd: 0,
      stableBeforeUsd: 1000,
      riskySharePct: 0,
      topRiskSharePct: 0,
      topRiskSymbol: "",
      redFlagCount: 0,
      maxExitSlippagePct: null,
      solCandles90d: [],
      goldCandles90d: [],
      auditedHoldings: [
        {
          ...holding,
          bucket: "stable",
          weightPct: 100,
          hasPermanentDelegate: false,
          mintAuthorityActive: false,
          freezeAuthorityActive: false,
          transferFeeBps: 0,
          exitSlippagePct: null,
          riskLevel: "ok",
          flagsVi: [],
          flagsEn: [],
        },
      ],
    };
    const spec = buildWalletSurgerySpec({
      report,
      pool: sol,
      rebalanceTargetPool: sol,
      solPool: sol,
      paxgPool: paxg,
      isVi: false,
    });
    const node: WhiteboardNodeItem = {
      id: "node_b09_ui",
      title: "Wallet Surgery",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
    };
    // Build flow BEFORE Kamino supply (as when user already had the plan open)
    const config = buildExecutionFlowFromGenUi({ genUiNode: node, pool: sol, allPools: [sol, paxg], isVi: false });
    expect(config.steps.length).toBeGreaterThanOrEqual(2);

    // Another run supplies 100 USDC into Kamino
    const supplyStep: ExecutionStepSpec = {
      id: "step_other_supply",
      stepNumber: 1,
      protocol: "kamino",
      actionKind: "kamino-supply",
      amountUsd: 100,
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: USDC_MINT,
      outputSymbol: "kUSDC",
      titleVi: "Gửi USDC",
      titleEn: "Supply USDC",
      subtitleVi: "",
      subtitleEn: "",
      deepLinkUrl: "",
      deepLinkLabel: "",
    };
    const supplied = settleDemoStep({
      wallet: createInitialPaperWallet(),
      step: supplyStep,
      amountUsd: 100,
      runId: "other_run",
      run: null,
      timestamp: ts,
      sim: {
        ...baseSim,
        ok: true,
        protocol: "kamino",
        protocolLabel: "Kamino",
        simulationMode: "public-dry-run",
        verificationScope: "bpf-tx-simulation",
        programIdsInvoked: [PROTOCOL_PROGRAM_IDS.kamino.programId],
        inputMint: USDC_MINT,
        outputMint: USDC_MINT,
        inAmountUi: 100,
        outAmountUi: 100,
        outSymbol: "kUSDC",
      },
    });
    expect(supplied.ok).toBe(true);
    if (!supplied.ok) return;

    useWorkbenchStore.setState({ paperWallet: supplied.wallet });
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(900);
    expect(Boolean(useWorkbenchStore.getState().paperWallet.readOnly)).toBe(false);

    // 1. Opening in GenUiPanel must hide Execute CTA (Simulation only)
    const panelView = render(
      createElement(
        LanguageProvider,
        null,
        createElement(
          TooltipProvider,
          null,
          createElement(
            QueryClientProvider,
            { client },
            createElement(GenUiPanel, {
              node,
              spec,
              pool: sol,
              title: "Wallet Surgery",
              values: {},
              mode: "dock",
              onChangeValue: vi.fn(),
            }),
          ),
        ),
      ),
    );
    expect(screen.queryByTestId("genui-open-workflow-cta")).toBeNull();
    panelView.unmount();

    // 2. Even if ExecutionPipelineRunner was already mounted with the old config, audit & buy must be blocked
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { protocol: string; amountUsd: number };
      if (body.protocol === "solana-audit") return auditOk();
      return jupiterSim({
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        inAmountUi: body.amountUsd,
        outAmountUi: body.amountUsd / 100,
        outSymbol: "SOL",
      });
    });

    renderRunner({ config, linkedGenUiNode: node, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(900);

    // 3. Ordinary DeFi strategy run STILL executes normally on the exact same encumbered wallet
    cleanup();
    const { ir: normalIr } = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      horizonDays: 30,
      leverageAllowed: false,
      capital: { amount: 100, symbol: "USDC", denomination: "usd" },
      legs: [{ id: "buy", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    });
    const { spec: normalSpec } = compileStrategyIR(normalIr!, {
      pools: [sol],
      primaryPool: sol,
      risk: null,
      jupiter: null,
      volatility: null,
    });
    const normalNode: WhiteboardNodeItem = {
      id: "node_normal_defi",
      title: "Buy SOL",
      kind: "genui-app",
      poolAddress: sol.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: normalSpec,
    };
    const normalConfig = buildExecutionFlowFromGenUi({ genUiNode: normalNode, pool: sol, allPools: [sol], isVi: false });
    renderRunner({ config: normalConfig, linkedGenUiNode: normalNode, resolvedPool: sol });
    await act(async () => {
      fireEvent.click(button("exec-run-step-1"));
    });
    await act(async () => {
      fireEvent.click(button("exec-run-step-2"));
    });
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(800);
    expect(useWorkbenchStore.getState().paperWallet.positions[SOL_MINT]?.amount).toBe(1);
  });
});
