import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/whiteboard-plan/route";
import { runAgentGenUi } from "../agent-genui";
import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue } from "../genui-engine";
import { plannerContext, plannerContextChanged } from "../genui/planner-context";
import { cachePools, poolMetadataCache } from "../genui/tools";
import type { AgentGenUiResponse } from "../genui/types";
import { clearHarnessSessionsForTest } from "../harness/session-store";
import { compileStrategyIR, type StrategyIR } from "../strategy-ir";
import { recompileGenUiSpecForLocale } from "../strategy-ir/recompile";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const sol = { ...SOL_POOL, address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ", priceUsd: 100 };
const chain = "Tôi có 10 SOL, stake Jito, vay Kamino 25% LTV, LP Orca ±10% trong 60 ngày.";
const base = { activePoolAddress: sol.address, locale: "vi" as const, currentGraph: { nodes: [], edges: [] } };
const app = (r: AgentGenUiResponse) => r.nextGraph.nodes.find(n => n.genUiApp)!;
const source = (r: AgentGenUiResponse) => app(r).genUiApp!.strategySource!.ir as StrategyIR;
const follow = (r: AgentGenUiResponse) => ({ ...base, sessionId: r.sessionId, currentGraph: r.nextGraph, selectedNodeId: app(r).id });
const request = (body: object) => POST(new NextRequest("http://localhost/api/whiteboard-plan", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
}));

async function post(prompt: string, previous?: AgentGenUiResponse, stream = false): Promise<AgentGenUiResponse> {
  const res = await request({ ...(previous ? follow(previous) : base), prompt, stream });
  const body = await res.text();
  expect(res.status, body.slice(0, 200)).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  if (!stream) return JSON.parse(body);
  const events = body.trim().split("\n").map(line => JSON.parse(line));
  expect(events.at(-1)?.type, body.slice(-200)).toBe("result");
  return events.at(-1).data;
}

beforeEach(() => {
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
  clearHarnessSessionsForTest();
  poolMetadataCache.clear();
  cachePools([sol]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  poolMetadataCache.clear();
});

describe("Whiteboard planner, offline VI/EN evaluation", () => {
  it("caps only the gauge fill, never the displayed health factor", async () => {
    const node = app(await runAgentGenUi({ ...base, prompt: chain }));
    const result = evaluateGenUiApp(node.genUiApp!, node.genUiValues, buildGenUiMarketContext(sol));
    const hf = result.scope.borrow_kamino_hf;
    expect(hf).toBeGreaterThan(3);
    const gauge = result.widgets.find(w => w.type === "gauge" && w.label.includes("Kamino"));
    expect(gauge).toMatchObject({ value: hf, formatted: formatGenUiValue(hf, "number"), pct: 100 });
  });

  it("keeps the same selected board over seven turns, alternates JSON and NDJSON and never clamps -40% to -30%", async () => {
    const initial = await post(chain, undefined, true);
    expect(source(initial).capital).toMatchObject({ amount: 10, symbol: "SOL" });
    const reduced = await post("Giữ nguyên mọi thứ, chỉ giảm LTV xuống 20%.", initial);
    const original = structuredClone(source(initial));
    const loan = original.legs.find(l => l.kind === "borrow")!;
    expect(loan.ltvPct).toBe(25);
    loan.ltvPct = 20;
    expect(source(reduced)).toEqual(original);
    expect(reduced.updatedNodeId).toBe(app(initial).id);
    const shock = await post("Nếu SOL giảm 40% thì sao?", reduced, true);
    const wider = compileStrategyIR({ ...original, shockRange: { minPct: -40, maxPct: 40 } },
      { pools: [sol], primaryPool: sol, volatility: null, risk: null, jupiter: null });
    const at40 = evaluateGenUiApp(wider.spec, { shockPct: -40 }, buildGenUiMarketContext(sol)).scope;
    expect(shock.reply).toContain("SOL -40%");
    expect(shock.reply).toContain(formatGenUiValue(at40.netPnlUsd, "usd_signed"));
    expect(shock.reply).toContain(formatGenUiValue(at40.netEquityUsd, "usd"));
    expect(shock.reply).toContain("HF " + at40[loan.id + "_hf"].toFixed(2));
    expect(app(shock).genUiValues).toEqual(app(reduced).genUiValues);
    const why = await post("Tại sao bạn chọn khoảng giá này?", shock);
    expect(why.reply).toContain("±10%");
    expect(why.reply).toContain("tối ưu");
    const ray = await post("Đổi Orca sang Raydium.", why, true);
    const lp = original.legs.find(l => l.kind === "clmm-lp")!;
    lp.dex = "raydium";
    expect(source(ray)).toEqual(original);
    const step = app(ray).genUiApp!.executionSteps!.find(x => x.action === "lp")!;
    expect(step.protocol).toBe("raydium");
    expect(step.deepLinkUrl).toContain("raydium");
    expect(step.poolAddress).toBeUndefined();
    expect(ray.reply).toContain("chưa xác nhận");
    expect(ray.reply).toContain("APR mô hình 0%");
    expect(app(ray).genUiValues).toEqual({ ...app(why).genUiValues, baseAprPct: 0 });
    const reserve = await post("Giữ lại 20% vốn làm dự phòng.", ray);
    expect(source(reserve).legs.at(-1)).toMatchObject({ kind: "reserve", asset: "USDC", funding: { weightPct: 20 } });
    expect(source(reserve).legs[0]).toMatchObject({ kind: "stake", funding: { weightPct: 80 } });
    const restored = await post("Quay lại phương án trước.", reserve, true);
    expect(source(restored)).toEqual(source(ray));
    expect(app(restored).genUiValues).toEqual(app(ray).genUiValues);
    for (const r of [reduced, shock, why, ray, reserve, restored]) {
      expect(r.sessionId).toBe(initial.sessionId);
      expect(r.llmCallsUsed).toBe(0);
      expect(r.newlyAddedNodeIds).toEqual([]);
      expect(r.action).toBe(r === shock || r === why ? "reply" : "update_genui");
    }
  });

  it("keeps an explicitly edited LP assumption on a DEX change and labels it in the reply", async () => {
    const initial = await post(chain);
    app(initial).genUiValues = { ...app(initial).genUiValues, baseAprPct: 13 };
    const ray = await post("Đổi Orca sang Raydium.", initial);
    expect(source(ray).legs.find(l => l.kind === "clmm-lp")).toMatchObject({ dex: "raydium", poolAprPct: 13 });
    expect(app(ray).genUiValues).toEqual(app(initial).genUiValues);
    expect(ray.reply).toContain("Giữ APR giả định 13%");
    expect(ray.reply).toContain("chưa xác nhận");
  });

  it("uses the current slider values, survives locale and node ID changes and distrusts a client price", async () => {
    const r = await runAgentGenUi({ ...base, prompt: chain });
    const n = app(r);
    n.id = "remapped-id";
    n.genUiApp = recompileGenUiSpecForLocale(n.genUiApp!, "en").spec;
    n.genUiValues = { ...n.genUiValues, capitalQty: 8, rangePct: 12, ltvPct: 22 };
    n.genUiApp.evaluatedSpotPriceUsd = 999_999;
    const reduced = await runAgentGenUi({ ...follow(r), prompt: "Reduce LTV to 18%", locale: "en" });
    expect(reduced.updatedNodeId).toBe(n.id);
    expect(source(reduced).capital.amount).toBe(8);
    expect(app(reduced).genUiValues).toMatchObject({ rangePct: 12, ltvPct: 18, capitalQty: 8 });
    expect(app(reduced).genUiApp?.evaluatedSpotPriceUsd).toBe(100);
    const simple = await runAgentGenUi({ ...follow(reduced), prompt: "Tôi là người mới, hãy giải thích đơn giản hơn." });
    expect(simple.reply).toMatch(/8 SOL.*18%/);
    const why = await runAgentGenUi({ ...follow(reduced), prompt: "Tại sao chiến lược này có thể bị thanh lý?" });
    expect(why.reply).toMatch(/LTV 18%.*HF.*thanh lý/);
    const undo = await runAgentGenUi({ ...follow(reduced), prompt: "undo" });
    expect(app(undo).genUiValues).toMatchObject({ rangePct: 12, ltvPct: 22, capitalQty: 8 });
  });

  it("isolates concurrent clients, refuses expired revisions, ambiguous targets and invalid pins", async () => {
    const [a, b] = await Promise.all([10, 15].map(q => runAgentGenUi({ ...base, prompt: chain.replace("10 SOL", q + " SOL") })));
    expect(a.sessionId).not.toBe(b.sessionId);
    const prompt = "Change LTV to 20%";
    const copied = await runAgentGenUi({ ...follow(a), sessionId: b.sessionId, prompt });
    expect(copied.action).toBe("reply");
    const other = { ...app(a), id: "other" };
    const currentGraph = { ...a.nextGraph, nodes: [...a.nextGraph.nodes, other] };
    expect((await runAgentGenUi({ ...follow(a), currentGraph, selectedNodeId: undefined, prompt })).action).toBe("reply");
    const update = await runAgentGenUi({ ...follow(a), currentGraph, selectedNodeId: "other", prompt });
    expect(update.updatedNodeId).toBe("other");
    expect(app(update)).toEqual(app(a));
    clearHarnessSessionsForTest();
    expect((await runAgentGenUi({ ...follow(a), prompt })).action).toBe("reply");
    expect((await request({ ...base, prompt: chain, pinnedTarget: { nodeId: "missing" } })).status).toBe(400);
    expect((await request({ ...base, prompt: chain, currentGraph: { nodes: "broken" } })).status).toBe(400);
  });

  it.each([
    ["Tôi chỉ muốn phân tích, chưa muốn tạo chiến lược giao dịch.", /chỉ phân tích/],
    ["Tôi chấp nhận lỗ tối đa 100 USD, tuyệt đối không vay.", /\$100.*vốn/],
    ["Tôi muốn giữ nguyên 30% USDC làm tiền dự phòng.", /chọn/],
    ["Tôi không muốn sử dụng Orca nữa.", /thay orca/],
    ["Vì sao LP có lợi nhuận nhưng vẫn thua HODL?", /Phí/],
    ["Điều gì có thể khiến kết quả backtest khác với thực tế?", /Nến/],
    ["Sign this transaction now", /ký giao dịch/],
    ["Tôi có 0.05 SOL.", /0\.05 SOL/],
  ])("answers without adding any graph or calling a provider for %s", async (prompt, expected) => {
    vi.stubEnv("LLM_API_KEY", "simulated");
    const r = await runAgentGenUi({ ...base, prompt });
    expect(r.action).toBe("reply");
    expect(r.reply).toMatch(expected);
    expect(r.nextGraph).toEqual(base.currentGraph);
    expect(r.mathAudit).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("sends only the selected tab's content, and detects late changes before applying a result", async () => {
  const first = await runAgentGenUi({ ...base, prompt: chain });
  const second = { ...app(first), id: "second" };
  const graph = { ...first.nextGraph, nodes: [...first.nextGraph.nodes, second] };
  const compact = plannerContext(graph, second.id);
  expect(compact.currentGraph.nodes.filter(n => n.genUiApp)).toEqual([second]);
  const response = await runAgentGenUi({ ...base, ...compact, sessionId: first.sessionId, prompt: "Change LTV to 18%" });
  expect(response.updatedNodeId).toBe(second.id);
  expect(plannerContextChanged(graph, graph)).toBe(false);
  expect(plannerContextChanged(graph, first.nextGraph)).toBe(true);
  expect(plannerContextChanged(graph, response.nextGraph)).toBe(true);
  expect(plannerContext(graph, "missing").currentGraph.nodes.some(n => n.genUiApp)).toBe(false);
});

it("rejects an ambiguous change, superseded tab, and a shock against the wrong asset", async () => {
  const r = await runAgentGenUi({ ...base, prompt: chain });
  for (const prompt of ["Change LTV to 22% and keep 15% in reserve", "What if BONK falls 30%?", "Set LTV to 99%"]) {
    const result = await runAgentGenUi({ ...follow(r), prompt });
    expect(result.action).toBe("reply");
    expect(result.nextGraph).toEqual(r.nextGraph);
    expect(result.reply).not.toMatch(/PnL/);
  }
  const removed = await runAgentGenUi({ ...follow(r), selectedNodeId: "missing", prompt: "Change LTV to 19%" });
  expect(removed.action).toBe("reply");
});

it("does not interpret an LTV what-if as an asset price shock", async () => {
  const r = await runAgentGenUi({ ...base, prompt: chain });
  const result = await runAgentGenUi({ ...follow(r), prompt: "What if I reduce LTV to 20%?" });
  expect(result.action).toBe("reply");
  expect(result.reply).toMatch(/LTV 25% → 20%.*\n.*HF/);
  expect(result.reply).not.toContain("SOL 20%");
  expect(result.reply).not.toContain("SOL -20%");
  expect(app(result).genUiValues?.ltvPct).toBe(25);
});

it("does not apply the chart asset or a USDC reserve to an explicit different asset", async () => {
  const r = await runAgentGenUi({ ...base, prompt: chain });
  for (const prompt of ["What if bonk falls 30%?", "Nếu bonk giảm 40% thì sao?", "Keep 20% SOL in reserve"]) {
    const result = await runAgentGenUi({ ...follow(r), prompt });
    expect(result.action, prompt).toBe("reply");
    expect(result.reply, prompt).not.toContain("PnL");
    expect(result.nextGraph).toEqual(r.nextGraph);
  }
});
