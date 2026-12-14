import { EventEmitter } from "node:events";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import { POST as plan } from "@/app/api/whiteboard-plan/route";
import { GET as compare } from "@/app/api/terminal/compare/route";
import { GET as crossIntel } from "@/app/api/terminal/cross-intel/route";
import { GET as markets } from "@/app/api/terminal/markets/route";
import { GET as tick } from "@/app/api/terminal/tick/route";
import { POST as simulate } from "@/app/api/protocol-simulate/route";
import { GET as wallet } from "@/app/api/solana-wallet/route";
import * as agent from "../agent-genui";
import * as gecko from "../coingecko";
import { acquireConcurrencySlot } from "../concurrency-limit";
import { cachePools, poolMetadataCache } from "../genui/tools";
import {
  clearHarnessSessionsForTest, getHarnessSessionCount, getOrCreateSession, hashClientKey,
  MAX_SESSIONS_PER_CLIENT, recordSessionCalculation, runWithSessionClientScope, SESSION_TTL_MS,
} from "../harness/session-store";
import { selectedStrategy } from "../harness/strategy-context";
import { consumeLlmCall, resetLlmBudgetForTest } from "../llm-budget";
import { CandleHub } from "../live-candles/hub";
import { indexedAccounts, mintAccount } from "../market-risk/mint-rpc";
import { PROTOCOL_PROGRAM_IDS } from "../protocol-simulate";
import { simulateVersionedTxBase64, withFailoverConnection } from "../protocol-tx/rpc";
import { checkRateLimit, getClientIp, resetRateLimitStore } from "../rate-limit";
import { isRpcBackedOff, recordRpcFailure } from "../rpc-backoff";
import { raceWithSignal } from "../server-state";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import * as chain from "../solana-onchain";
import * as walletRpc from "../solana-wallet-rpc";
import { resolveLlmConfig, translatePromptToStrategyIR } from "../strategy-ir/llm-translator";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const graph = { nodes: [], edges: [] };
const prompt = "Stake 10 SOL via Jito";
const base = { prompt, currentGraph: graph, activePoolAddress: SOL_POOL.address, locale: "en" as const };
const reply: agent.AgentGenUiResponse = {
  reply: "ok", nextGraph: graph, plannerSource: "local", toolTrace: [], followUpPrompts: [], newlyAddedNodeIds: [],
};
const post = (path: string, body: object, signal?: AbortSignal) => new NextRequest("http://localhost/api/" + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
});
const planner = (body: object = {}) => plan(post("whiteboard-plan", { prompt, ...body }));
const audit = (signal?: AbortSignal) => simulate(post("protocol-simulate", {
  protocol: "solana-audit", amountUsd: 0, outputMint: SOL_MINT,
}, signal));
const terminal = (path: string, signal?: AbortSignal, ip = "203.0.113.7") =>
  new NextRequest("http://localhost/api/terminal/" + path, { signal, headers: { "x-forwarded-for": ip } });

beforeEach(() => {
  vi.stubEnv("TRUST_PROXY_PLATFORM", "proxy");
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("LLM_DAILY_MAX_CALLS", "");
  vi.stubEnv("LIVE_CANDLES_MAX_STREAMS_PER_IP", "");
  vi.stubEnv("COINGECKO_API_TIER", "public");
  vi.stubEnv("COINGECKO_API_KEY", "");
  vi.stubEnv("JUPITER_API_KEY", "");
  vi.stubEnv("SOLANA_RPC_URL", "");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
  cachePools([SOL_POOL]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetRateLimitStore();
  resetLlmBudgetForTest();
  clearHarnessSessionsForTest();
  gecko.clearCoinGeckoCachesForTest();
  poolMetadataCache.clear();
});

function expectBusy(response: Response, seconds = 5) {
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe(String(seconds));
  expect(response.headers.get("cache-control")).toBe("no-store");
}

describe("server-owned sessions", () => {
  it("never adopts a supplied ID, including on expiry or when another client owns it", () => {
    const supplied = "ses_" + "1".repeat(32);
    const now = Date.now();
    const first = getOrCreateSession(supplied, now, "A");
    expect(first.sessionId).toMatch(/^ses_[a-f0-9]{32}$/);
    expect(first.sessionId).not.toBe(supplied);
    expect(getOrCreateSession(supplied, now, "A")).not.toBe(first);
    expect(getOrCreateSession(first.sessionId, now, "B").sessionId).not.toBe(first.sessionId);
    expect(getOrCreateSession(first.sessionId, now, "A")).toBe(first);
    expect(getOrCreateSession(first.sessionId, now + SESSION_TTL_MS + 1, "A").sessionId).not.toBe(first.sessionId);
  });

  it("keeps 32 sessions per client, evicts the oldest and preserves other clients' calculations", () => {
    expect(MAX_SESSIONS_PER_CLIENT).toBe(32);
    const owner = getOrCreateSession(undefined, "A");
    recordSessionCalculation(owner.sessionId, "test", "private", {}, Date.now(), "A");
    const others = Array.from({ length: 32 }, () => getOrCreateSession(undefined, "B"));
    expect(getHarnessSessionCount()).toBe(33);
    expect(getOrCreateSession(others[0].sessionId, "B")).toBe(others[0]);
    getOrCreateSession(undefined, "B");
    expect(getHarnessSessionCount()).toBe(33);
    expect(getOrCreateSession(others[1].sessionId, "B")).not.toBe(others[1]);
    expect(getOrCreateSession(owner.sessionId, "A").verifiedCalculations[0].summary).toBe("private");
  });

  it.each([{ pinnedTarget: {} }, { currentGraph: { nodes: "invalid" } }, { walletAddress: "invalid" }])(
    "rejects invalid %j before allocating a session", async body => {
      const before = getHarnessSessionCount();
      const res = await planner(body);
      expect(res.status).toBe(400);
      expect(getHarnessSessionCount()).toBe(before);
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it("shares the scope, session, revision history, limits and warnings across module loads", async () => {
    const scope = hashClientKey("203.0.113.20");
    const result = await runWithSessionClientScope(scope, () => agent.runAgentGenUi(base));
    const session = getOrCreateSession(result.sessionId, scope);
    const node = result.nextGraph.nodes.find(n => n.genUiApp)!;
    const request = { ...base, currentGraph: result.nextGraph, selectedNodeId: node.id };
    expect(selectedStrategy(request, session)?.id).toBe(node.genUiApp?.specId);
    const limit = { limit: 1, windowMs: 60_000 };
    expect(checkRateLimit("test", limit).ok).toBe(true);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    getClientIp(terminal("compare"));
    vi.resetModules();
    const other = await import("../harness/session-store");
    const revisions = await import("../harness/strategy-context");
    const rate = await import("../rate-limit");
    await runWithSessionClientScope(scope, async () => {
      await Promise.resolve();
      const same = other.getOrCreateSession(result.sessionId);
      expect(same).toBe(session);
      expect(revisions.selectedStrategy(request, same)?.id).toBe(node.genUiApp?.specId);
    });
    expect(rate.checkRateLimit("test", limit).ok).toBe(false);
    rate.getClientIp(terminal("compare"));
    expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Vercel"));
    rate.resetRateLimitStore();
    expect(checkRateLimit("test", limit).ok).toBe(true);
  });
});

describe("live candle viewer accounting", () => {
  function setup() {
    const dial = vi.fn(() => Object.assign(new EventEmitter(), { terminate: vi.fn() }) as unknown as WebSocket);
    const hub = new CandleHub({ canStream: async () => true, recordFrame: () => true }, dial);
    return { hub, dial };
  }

  it("counts distinct feeds per IP, frees only the final viewer and retains the other IP", async () => {
    const { hub, dial } = setup();
    const a = vi.fn(), b = vi.fn();
    const leave = hub.watch("one", "1m", "A", a);
    const last = hub.watch("one", "1m", "A", a);
    hub.watch("one", "1m", "B", b);
    hub.watch("two", "1m", "A", a);
    hub.watch("three", "1m", "A", a);
    expect(a).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "capacity" });
    leave();
    leave();
    hub.watch("three", "1m", "A", a);
    expect(a).toHaveBeenCalledTimes(2);
    last();
    hub.watch("three", "1m", "A", a);
    await Promise.resolve();
    expect(a).toHaveBeenCalledTimes(2);
    expect(dial).toHaveBeenCalledTimes(3);
    const firstSocket = dial.mock.results[0].value;
    expect(firstSocket.terminate).not.toHaveBeenCalled();
    firstSocket.emit("close");
    expect(b).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "unavailable" });
    hub.shutdown();
  });

  it("honors the override even on an existing feed, and clears all counts at shutdown", () => {
    vi.stubEnv("LIVE_CANDLES_MAX_STREAMS_PER_IP", "1");
    const { hub } = setup();
    const viewer = vi.fn();
    hub.watch("pool", "1m", "A", viewer);
    hub.watch("pool", "5m", "B", vi.fn());
    hub.watch("pool", "5m", "A", viewer);
    expect(viewer).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "capacity" });
    hub.shutdown();
    viewer.mockClear();
    hub.watch("pool", "5m", "A", viewer);
    expect(viewer).not.toHaveBeenCalled();
    hub.shutdown();
  });
});

describe("daily LLM attempts and production configuration", () => {
  const config = { apiKey: "fixture", baseUrl: "https://model.invalid/v1", model: "test" };
  const translate = (baseUrl = config.baseUrl) =>
    translatePromptToStrategyIR({ config: { ...config, baseUrl }, prompt, uiLocale: "en" });

  it("charges each attempt, refuses the next retry, and leaves a local plan available", async () => {
    vi.stubEnv("LLM_DAILY_MAX_CALLS", "1");
    vi.stubEnv("LLM_API_KEY", "fixture");
    vi.stubEnv("LLM_BASE_URL", config.baseUrl);
    const provider = vi.fn(async (url: string) => !url.includes("chat/completions") ? new Response(null, { status: 503 }) : Response.json({ choices: [{ message: { content: "invalid JSON" } }] }));
    vi.stubGlobal("fetch", provider);
    expect(await translate()).toMatchObject({ ok: false, ir: null, error: "daily_budget_exceeded", llmCallsUsed: 1 });
    expect(await translate()).toMatchObject({ ok: false, ir: null, error: "daily_budget_exceeded", llmCallsUsed: 0 });
    const local = await agent.runAgentGenUi({ ...base, forceLlmRetry: true });
    expect(local).toMatchObject({ plannerSource: "local", llmCallsUsed: 0, fallbackNotice: { reason: "daily_budget_exceeded" } });
    const node = local.nextGraph.nodes.find(n => n.genUiApp)!;
    const input = node.genUiApp!.inputs[0];
    const patch = await agent.runAgentGenUi({
      ...base, prompt: "Rename to My Savings", currentGraph: local.nextGraph, sessionId: local.sessionId,
      pinnedTarget: { nodeId: node.id, targetId: "input", kind: "input", inputKey: input.key, label: input.label },
    });
    expect(patch).toMatchObject({ action: "update_genui", updatedNodeId: node.id, plannerSource: "local", llmCallsUsed: 0 });
    expect(patch.nextGraph.nodes.find(n => n.id === node.id)?.genUiApp?.inputs[0]).toMatchObject({ key: input.key, label: "My Savings" });
    expect(provider.mock.calls.filter(([url]) => String(url).includes("chat/completions"))).toHaveLength(1);
  });

  it("defaults to 2000, resets at midnight UTC, and disables the cap only with zero", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-14T23:59:59.999Z"));
    expect(consumeLlmCall()).toEqual({ allowed: true, used: 1, limit: 2000 });
    vi.stubEnv("LLM_DAILY_MAX_CALLS", "1");
    vi.resetModules();
    const other = await import("../llm-budget");
    expect(other.consumeLlmCall()).toEqual({ allowed: false, used: 1, limit: 1 });
    vi.advanceTimersByTime(1);
    expect(consumeLlmCall()).toEqual({ allowed: true, used: 1, limit: 1 });
    vi.stubEnv("LLM_DAILY_MAX_CALLS", "0");
    expect(consumeLlmCall()).toEqual({ allowed: true, used: 2, limit: 0 });
    vi.stubEnv("LLM_DAILY_MAX_CALLS", "-1");
    expect(consumeLlmCall().limit).toBe(2000);
  });

  it("blocks insecure remote and malformed production URLs before credentials or credits leave", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LLM_API_KEY", "fixture");
    for (const url of ["http://provider.invalid", "http://localhost@provider.invalid", "not a URL", "ftp://provider.invalid"]) {
      vi.stubEnv("LLM_BASE_URL", url);
      expect(resolveLlmConfig()).toEqual({ ok: false, error: "insecure_llm_base_url" });
      expect(await translate(url)).toMatchObject({ ok: false, error: "insecure_llm_base_url", llmCallsUsed: 0 });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(consumeLlmCall().used).toBe(1);
    for (const url of ["http://localhost:8080", "http://127.0.0.1", "http://[::1]", config.baseUrl]) {
      expect(await translate(url)).toMatchObject({ error: "api_error", llmCallsUsed: 1 });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("request and stream lifetimes", () => {
  it("keeps all twelve planner slots through NDJSON, emits keepalives and clears timers on both exits", async () => {
    vi.useFakeTimers();
    const baseline = vi.getTimerCount();
    const held = Promise.withResolvers<agent.AgentGenUiResponse>();
    const run = vi.spyOn(agent, "runAgentGenUi").mockReturnValue(held.promise);
    const streams = await Promise.all(Array.from({ length: 12 }, () => planner({ stream: true })));
    expect(streams.every(res => res.status === 200)).toBe(true);
    expectBusy(await planner());
    expect(getHarnessSessionCount()).toBe(12);
    const reader = streams[0].body!.getReader();
    await vi.advanceTimersByTimeAsync(30_000);
    for (let i = 0; i < 2; i++) {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"type":"keepalive"}\n');
    }
    await reader.cancel();
    expect(run.mock.calls[0][0].signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(baseline + 22);
    const replacement = await planner({ stream: true });
    expect(replacement.status).toBe(200);
    expectBusy(await planner());
    held.resolve(reply);
    expect(await replacement.text()).toContain('"type":"result"');
    await Promise.all(streams.slice(1).map(stream => stream.text()));
    expect(vi.getTimerCount()).toBe(baseline);
    expect((await planner()).status).toBe(200);
  });

  it("returns 500 and logs a scrubbed diagnostic for unexpected planner errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(agent, "runAgentGenUi").mockRejectedValue(new Error("failed https://test.invalid?token=private"));
    const response = await planner();
    expect(response.status).toBe(500);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
    expect(await response.text()).not.toContain("private");
  });

  it("limits comparisons to six, and keeps the abandoned owner's work joinable", async () => {
    const gate = Promise.withResolvers<void>();
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockImplementation(async () => {
      await gate.promise;
      return { pools: [], source: "fallback" };
    });
    const run = (id: number, signal?: AbortSignal) => compare(terminal("compare?symbols=LIMIT" + id, signal));
    const c = new AbortController();
    const first = run(0, c.signal);
    c.abort();
    expect((await first).status).toBe(499);
    const waiting = [run(0), run(1), run(2), run(3), run(4)];
    expectBusy(await run(5));
    expect(search).toHaveBeenCalledTimes(5);
    gate.resolve();
    expect((await Promise.all(waiting)).every(res => res.status === 200)).toBe(true);
    expect((await run(5)).status).toBe(200);
  });

  it("limits comparison requests to 20 per IP per minute", async () => {
    vi.useFakeTimers();
    vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [], source: "fallback" });
    const run = (ip?: string) => compare(terminal("compare?symbols=xyz", undefined, ip));
    for (let i = 0; i < 20; i++) expect((await run()).status).toBe(200);
    expect((await run()).status).toBe(429);
    expect((await run("203.0.113.8")).status).toBe(200);
    vi.advanceTimersByTime(60_000);
    expect((await run()).status).toBe(200);
  });

  it("bounds ten simulations until actual work settles, even after a disconnect", async () => {
    const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let started = 0;
    vi.spyOn(chain, "fetchSolanaMintOnChainIntel").mockImplementation(async () => {
      if (++started === 10) ready.resolve();
      await gate.promise;
      throw new Error("RPC unavailable");
    });
    const controller = new AbortController();
    const first = audit(controller.signal);
    const rest = Array.from({ length: 9 }, () => audit());
    await ready.promise;
    controller.abort();
    expect((await first).status).toBe(499);
    expectBusy(await audit());
    expect(started).toBe(10);
    gate.resolve();
    expect((await Promise.all(rest)).every(res => res.status === 502)).toBe(true);
    expect((await audit()).status).toBe(502);
    expect(started).toBe(11);
  });

  it("does not release a newer slot when an older callback runs twice", () => {
    const release = acquireConcurrencySlot("compare", 1)!;
    expect(acquireConcurrencySlot("compare", 1)).toBeNull();
    release();
    const next = acquireConcurrencySlot("compare", 1)!;
    release();
    expect(acquireConcurrencySlot("compare", 1)).toBeNull();
    next();
  });

  it("preserves all 64 cross-intel reads when full and lets a new waiter join an abandoned request", async () => {
    const gate = Promise.withResolvers<void>();
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockImplementation(async () => {
      await gate.promise;
      return { pools: [], source: "fallback" };
    });
    const run = (i: number, signal?: AbortSignal) =>
      crossIntel(terminal("cross-intel?symbol=TEST" + i, signal, "203.0.113." + (i + 1)));
    const controller = new AbortController();
    const first = run(0, controller.signal);
    controller.abort();
    expect((await first).status).toBe(499);
    const active = Array.from({ length: 63 }, (_, i) => run(i + 1));
    expectBusy(await run(64), 3);
    const shared = run(0);
    expect(search).toHaveBeenCalledTimes(64);
    gate.resolve();
    expect((await Promise.all([...active, shared])).every(res => res.status === 404)).toBe(true);
    expect((await run(64)).status).toBe(404);
  });

  it("returns an empty 499 without waiting for the wallet backend", async () => {
    const held = Promise.withResolvers<never>();
    vi.spyOn(walletRpc, "fetchSolanaWalletPortfolio").mockReturnValue(held.promise);
    const c = new AbortController();
    const result = wallet(new NextRequest("http://localhost/api/solana-wallet?address=" + SOL_MINT, { signal: c.signal }));
    c.abort();
    const response = await result;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe("");
    held.reject(new Error("late failure"));
  });

  it("rejects with AbortError for an already disconnected waiter and observes late rejections", async () => {
    const c = new AbortController();
    c.abort(new Error("disconnected"));
    const held = Promise.withResolvers<never>();
    await expect(raceWithSignal(held.promise, c.signal)).rejects.toMatchObject({ name: "AbortError" });
    held.reject(new Error("late upstream rejection"));
    await expect(raceWithSignal(Promise.reject(new Error("upstream")))).rejects.toThrow("upstream");
  });
});

describe("shared upstream guards", () => {
  it("coalesces tick and market calls across bundle loads and honors Retry-After only for that URL", async () => {
    vi.resetModules();
    const other = await import("../coingecko");
    const held = Promise.withResolvers<Response>();
    const provider = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => held.promise);
    vi.stubGlobal("fetch", provider);
    const path = "/networks/solana/pools/" + SOL_MINT + "?include=base_token,quote_token,dex";
    const c = new AbortController();
    const first = raceWithSignal(other.fetchJsonWithFallback(path), c.signal);
    const second = tick(terminal("tick?pool=" + SOL_MINT));
    c.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][1].signal?.aborted).toBe(false);
    expect(provider.mock.calls[0][1].redirect).toBe("error");
    held.resolve(new Response(null, { status: 429, headers: { "Retry-After": "20" } }));
    expect((await second).status).toBe(502);
    await expect(gecko.fetchJsonWithFallback(path)).rejects.toThrow("429");
    expect(provider).toHaveBeenCalledTimes(1);
    provider.mockResolvedValueOnce(Response.json({ data: [] }));
    expect((await other.fetchJsonWithFallback("/another")).source).toBe("geckoterminal-public");
  });

  it("falls back on an incomplete Pro tick without forwarding its key", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "fixture");
    const pool = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
    const provider = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/key")) return Response.json({
        monthly_call_credit: 1000, current_remaining_monthly_calls: 950, current_total_monthly_calls: 50,
      });
      if (new Headers(init.headers).has("x-cg-pro-api-key")) return Response.json({ data: null });
      return Response.json({ data: {
        attributes: { address: pool, base_token_price_usd: "123.4" },
        relationships: {
          base_token: { data: { id: "solana_" + SOL_MINT } },
          quote_token: { data: { id: "solana_" + USDC_MINT } },
        },
      } });
    });
    vi.stubGlobal("fetch", provider);
    const response = await tick(terminal("tick?pool=" + pool));
    expect(await response.json()).toMatchObject({ priceUsd: 123.4, source: "GeckoTerminal" });
    const reads = provider.mock.calls.filter(([url]) => url.includes("/pools/"));
    expect(reads.map(([url]) => new URL(url).hostname)).toEqual(["pro-api.coingecko.com", "api.geckoterminal.com"]);
    expect(new Headers(reads[1][1].headers).has("x-cg-pro-api-key")).toBe(false);
  });

  it("refuses new URLs at capacity without displacing an outstanding market read", async () => {
    const held = Promise.withResolvers<void>();
    const provider = vi.fn(async (url: string) => {
      await held.promise;
      return Response.json({ url });
    });
    vi.stubGlobal("fetch", provider);
    const run = (i: number) => gecko.fetchJsonWithFallback("/pending/" + i);
    const active = Array.from({ length: 128 }, (_, i) => run(i));
    await expect(run(128)).rejects.toThrow("capacity");
    const first = run(0);
    expect(provider).toHaveBeenCalledTimes(128);
    held.resolve();
    const readings = await Promise.all(active);
    expect(await first).toEqual(readings[0]);
    await run(128);
    expect(provider).toHaveBeenCalledTimes(129);
  });

  it("uses CoinGecko v3 for the screener and drops Demo credentials on public fallback", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "demo");
    vi.stubEnv("COINGECKO_API_KEY", "fixture");
    const provider = vi.fn(async (_url: string, init: RequestInit) =>
      new Headers(init.headers).has("x-cg-demo-api-key") ? new Response(null, { status: 503 })
        : Response.json([{ id: "solana", symbol: "sol", current_price: 100 }]));
    vi.stubGlobal("fetch", provider);
    const res = await markets(terminal("markets?category=rwa"));
    expect(await res.json()).toMatchObject({ source: "coingecko-public", coins: [{ id: "solana" }] });
    expect(provider).toHaveBeenCalledTimes(2);
    for (const [url, init] of provider.mock.calls) {
      expect(url).toMatch(/^https:\/\/api\.coingecko\.com\/api\/v3\/coins\/markets\?/);
      expect(init.redirect).toBe("error");
    }
    expect(new Headers(provider.mock.calls[1][1].headers).has("x-cg-demo-api-key")).toBe(false);
  });

  it("isolates -32601 by method, including real mint and index reader code paths", async () => {
    const url = "https://index-disabled.invalid";
    const provider = vi.fn(async (_url: string, init: RequestInit) =>
      JSON.parse(String(init.body)).method === "getTokenLargestAccounts"
        ? Response.json({ error: { code: -32601 } })
        : Response.json({ result: { value: {}, context: { slot: 42 } } }));
    vi.stubGlobal("fetch", provider);
    expect(await indexedAccounts([url], SOL_MINT)).toMatchObject({ ok: false, errorCode: -32601 });
    expect(isRpcBackedOff(url, "getTokenLargestAccounts")).toBe(true);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(false);
    expect(isRpcBackedOff(url)).toBe(false);
    expect(await indexedAccounts([url], USDC_MINT)).toMatchObject({ ok: false, errorCode: -32601 });
    expect((await mintAccount([url], SOL_MINT)).accountRes.slot).toBe(42);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each([429, 403, 401])("isolates indexed HTTP %i and honors a shorter Retry-After", status => {
    vi.useFakeTimers();
    const url = "https://indexed-" + status + ".invalid";
    recordRpcFailure(url, "getTokenLargestAccounts", status, "10");
    vi.advanceTimersByTime(9_999);
    expect(isRpcBackedOff(url, "getTokenLargestAccounts")).toBe(true);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(false);
    expect(isRpcBackedOff(url)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isRpcBackedOff(url, "getTokenLargestAccounts")).toBe(false);
  });

  it.each([429, 403, 401])("uses the provider-wide default for HTTP %i without a valid delay", status => {
    vi.useFakeTimers();
    const url = "https://ttl-" + status + ".invalid";
    const ttl = status === 429 ? 60_000 : 300_000;
    for (const header of [undefined, "invalid", "0", new Date(Date.now() - 10_000).toUTCString()]) {
      recordRpcFailure(url, "simulateTransaction", status, header);
      vi.advanceTimersByTime(ttl - 1);
      expect(isRpcBackedOff(url, "getAccountInfo")).toBe(true);
      expect(isRpcBackedOff(url, "getTokenLargestAccounts")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(isRpcBackedOff(url)).toBe(false);
    }
    recordRpcFailure(url, undefined, status, "601");
    recordRpcFailure(url, "simulateTransaction", 429, "1");
    vi.advanceTimersByTime(600_999);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isRpcBackedOff(url)).toBe(false);
  });

  it("honors a short provider deadline, with a one-second floor for HTTP dates", () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-14T00:00:00.750Z"));
    const url = "https://short-deadline.invalid";
    recordRpcFailure(url, "getAccountInfo", 403, "Mon, 14 Dec 2026 00:00:01 GMT");
    vi.advanceTimersByTime(999);
    expect(isRpcBackedOff(url, "simulateTransaction")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isRpcBackedOff(url)).toBe(false);
    recordRpcFailure(url, "simulateTransaction", 429, "10");
    vi.advanceTimersByTime(9_999);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isRpcBackedOff(url)).toBe(false);
  });

  it("shares provider throttling between the Jupiter simulation and .sol resolution", async () => {
    const url = "https://simulation-throttle.invalid";
    vi.stubEnv("SOLANA_RPC_URL", url);
    const provider = vi.fn(async (endpoint: string, init: RequestInit) => {
      if (endpoint.includes("/quote?")) return Response.json({
        inputMint: SOL_MINT, outputMint: USDC_MINT, swapMode: "ExactIn",
        inAmount: "1000000000", outAmount: "100000000", otherAmountThreshold: "99500000",
        slippageBps: 50, priceImpactPct: "0.001", routePlan: [{ swapInfo: { label: "Orca" } }],
      });
      if (endpoint.endsWith("/swap")) return Response.json({ swapTransaction: "unsigned-fixture" });
      if (endpoint === url) return new Response(null, { status: 429 });
      if (JSON.parse(String(init.body)).method === "getAccountInfo") return Response.json({ result: { value: null } });
      const logs = [`Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} invoke [1]`];
      return Response.json({ result: { context: { slot: 42 }, value: { err: null, logs } } });
    });
    vi.stubGlobal("fetch", provider);
    const result = await simulate(post("protocol-simulate", {
      protocol: "jupiter", inputMint: SOL_MINT, outputMint: USDC_MINT, inputAmountUi: 1, amountUsd: 100, slippageBps: 50,
    }));
    expect(await result.json()).toMatchObject({ ok: true, slot: 42 });
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(true);
    const lookup = await wallet(new NextRequest("http://localhost/api/solana-wallet?address=prtwotest.sol"));
    expect(lookup.status).toBe(404);
    expect(provider.mock.calls.filter(([endpoint]) => endpoint === url)).toHaveLength(1);
  });

  it("skips a disabled simulation method without pausing other methods", async () => {
    const url = "https://no-simulation.invalid";
    const provider = vi.fn(async (endpoint: string) =>
      Response.json({ error: { code: endpoint === url ? -32601 : -32602, message: "unavailable" } }));
    vi.stubGlobal("fetch", provider);
    const run = () => simulateVersionedTxBase64({ txBase64: "test", targetProgramId: SOL_MINT, preferredRpcUrl: url });
    await run();
    expect(isRpcBackedOff(url, "simulateTransaction")).toBe(true);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(false);
    await run();
    expect(provider.mock.calls.filter(([endpoint]) => endpoint === url)).toHaveLength(1);
  });

  it.each([429, 403, 401])("shares web3.js HTTP %i backoff with mint reads and later connections", async status => {
    const url = "https://web3-" + status + ".invalid";
    vi.stubEnv("SOLANA_RPC_URL", url);
    const attempt = vi.fn(async ({ rpcUrl }: { rpcUrl: string }) => {
      if (rpcUrl === url) throw new Error("failed to get account: " + status + " denied");
      return rpcUrl;
    });
    expect(await withFailoverConnection(attempt)).not.toBe(url);
    expect(isRpcBackedOff(url, "getAccountInfo")).toBe(true);
    expect((await mintAccount([url], SOL_MINT)).accountRes).toMatchObject({ ok: false, status });
    expect(fetch).not.toHaveBeenCalled();
    expect(await withFailoverConnection(attempt)).not.toBe(url);
    expect(attempt).toHaveBeenCalledTimes(3);
  });
});
