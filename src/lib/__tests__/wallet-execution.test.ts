import { describe, expect, it } from "vitest";
import { buildWalletSurgerySpec } from "../genui/presets/wallet-surgery";
import { parseAndNormalizeGenUiAppSpec } from "../genui-engine";
import { executionIssue } from "../strategy-ir/execution-availability";
import { walletLedger } from "../wallet-ledger";
import { USDC_MINT } from "../solana-assets";
import type { WalletSurgeryReport } from "../solana-wallet-surgery";
import { PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";

const usdt = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const wormhole = "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe";

function fixture(mint: string, symbol: string, bucket: "stable" | "gold" | "risky", priceUsd = 1): WalletSurgeryReport {
  const holding = { mint, symbol, name: symbol, amount: 1000, decimals: mint === wormhole ? 8 : 6, priceUsd,
    valueUsd: 1000 * priceUsd, tokenProgram: "spl-token" as const };
  const portfolio = { address: "demo", solBalance: 0, solPriceUsd: 100, totalValueUsd: holding.valueUsd,
    tokenCount: 1, token2022Count: 0, rpcSource: "demo-paper-wallet", fetchedAt: new Date().toISOString(), holdings: [holding] };
  return { ...portfolio, label: "Demo", ledger: walletLedger(portfolio), source: "demo-wallet", redFlagCount: 0,
    maxExitSlippagePct: null, topRiskSymbol: symbol, topRiskSharePct: 100, riskySharePct: bucket === "risky" ? 100 : 0,
    riskyBeforeUsd: bucket === "risky" ? holding.valueUsd : 0, goldBeforeUsd: bucket === "gold" ? holding.valueUsd : 0,
    stableBeforeUsd: bucket === "stable" ? holding.valueUsd : 0, solCandles90d: [], goldCandles90d: [],
    auditedHoldings: [{ ...holding, bucket, weightPct: 100, hasPermanentDelegate: false, mintAuthorityActive: false,
      freezeAuthorityActive: false, transferFeeBps: 0, exitSlippagePct: null, riskLevel: "warning", flagsVi: [], flagsEn: [] }] };
}
function plan(report: WalletSurgeryReport, paxgPool = PAXG_POOL, isVi = true) {
  const pool = report.stableBeforeUsd ? SOL_POOL : paxgPool;
  const spec = buildWalletSurgerySpec({ report, pool, rebalanceTargetPool: pool, solPool: SOL_POOL, paxgPool, isVi });
  const node = { id: "rebalance", title: "Demo", kind: "genui-app" as const, poolAddress: pool.address,
    collapsed: false, params: DEFAULT_NODE_PARAMS, genUiApp: spec };
  const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool, allPools: [SOL_POOL, paxgPool], isVi });
  return { spec, pool, flow };
}

describe("wallet treasury must cover the mint actually debited", () => {
  it.each([true, false])("binds each USDC purchase and its saved evidence, vi=%s", isVi => {
    const { spec, pool, flow } = plan(fixture(USDC_MINT, "USDC", "stable"), PAXG_POOL, isVi);
    expect(executionIssue(spec, pool)).toBeUndefined();
    expect(flow.steps.slice(1).map(s => [s.inputMint, s.outputMint, s.poolAddress])).toEqual([
      [USDC_MINT, SOL_POOL.baseMint, SOL_POOL.address], [USDC_MINT, PAXG_POOL.baseMint, PAXG_POOL.address],
    ]);
    const saved = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;
    expect(executionIssue(saved, pool)).toBeUndefined();
    expect(executionIssue(saved, pool, saved.walletExecution!.observedAt + 120_000)).toBe("stale");
    expect(executionIssue({ ...saved, walletExecution: undefined }, pool)).toBe("legacy");
    saved.executionSteps!.pop();
    expect(executionIssue(saved, pool)).toBe("coverage");
  });
  it.each([fixture(usdt, "USDT", "stable"), fixture(USDC_MINT, "USDC", "stable", 0.72),
    fixture(wormhole, "PAXG", "gold", 3120)])("never spends a whole bucket as a different asset", report => {
    const { spec, flow } = plan(report);
    expect(spec.projectionOnly).toBe("funding");
    expect(flow.steps).toEqual([]);
  });
  it("can debit the matching PAXG representation, never an address selected by ticker alone", () => {
    const report = fixture(wormhole, "PAXG", "gold", 3120);
    const { flow } = plan(report, { ...PAXG_POOL, baseMint: wormhole });
    expect(flow.steps[1]).toMatchObject({ inputMint: wormhole, outputMint: USDC_MINT });
    const wrong = plan(report, { ...PAXG_POOL, baseMint: usdt });
    expect(wrong.spec.projectionOnly).toBe("identity");
    expect(wrong.flow.steps).toEqual([]);
    expect(plan(fixture("fake11111111111111111111111111111111", "USDC", "risky")).flow.steps).toEqual([]);
  });
});
