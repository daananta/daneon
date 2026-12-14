import { isLiveTicketQuote, plannerBuyQuote, quoteIsCurrent } from "@/lib/ticket-quote";
import { type AgentToolRunner, isTrustedPoolForBaseSymbol, selectBestPoolForSymbol } from "@/lib/genui/tools";
import { evaluateMarket, type MarketSignal } from "@/lib/market-risk/evaluate";
import { selectedEvidence } from "@/lib/market-risk/provider";
import { formatQuoteAtoms, formatQuoteDelta } from "@/lib/quote-display";
import { fetchJupiterDirectSwapQuote, SOL_MINT, USDC_MINT, type JupiterLiveQuote } from "@/lib/solana-onchain";
import { roundTrip } from "@/lib/swap-intent";
import type { SolanaPool } from "@/lib/types";
import type { MarketTopic } from "./advice";
import { AmbiguousMint } from "@/lib/strategy-ir/evidence-fetcher";
import { MissingMarketEvidence } from "@/lib/strategy-ir/formula-helpers";
import { formatUsdCompact } from "@/lib/format";

const pct = (n: number) => n.toFixed(2) + "%";
function warning(s: MarketSignal, vi: boolean, token: string, sampleSize?: number) {
  switch (s.kind) {
    case "top10": return "Top 10 · " + token + " " + pct(s.value);
    case "outflow": return (vi ? "rút ròng " : "net withdrawals ") + pct(s.value) + " / " + s.hours + "h";
    case "flagged": return s.value + (vi ? " giao dịch bị gắn cờ" : " flagged trades") +
      (sampleSize ? (vi ? " trong mẫu " : " in a sample of ") + sampleSize : "");
    case "fading": return (vi ? "khối lượng 1h " : "1h volume ") + pct(s.value) + (vi ? " so với trung bình 5h trước" : " vs prior 5h average");
    case "maker": return (vi ? "một ví chiếm " : "one wallet accounts for ") + pct(s.value) + (vi ? " giá trị mẫu" : " of sampled volume");
    case "sells": return (vi ? "lệnh bán trong 1 giờ " : "sell share of 1h trade count ") + pct(s.value);
  }
}

async function exitQuote(entry: JupiterLiveQuote) {
  if (entry.outputDecimals === null) return null;
  const exit = await fetchJupiterDirectSwapQuote({
    inputMint: entry.outputMint, outputMint: USDC_MINT, amountRaw: entry.outAmount,
    slippageBps: entry.slippageBps, inputDecimals: entry.outputDecimals, outputDecimals: 6,
  });
  const q = exit.quote;
  if (!isLiveTicketQuote(q, { inputMint: entry.outputMint, outputMint: USDC_MINT, amountRaw: entry.outAmount,
      slippageBps: entry.slippageBps }) || q.inputDecimals !== entry.outputDecimals || q.outputDecimals !== 6 ||
      q.observedAt !== Date.parse(exit.fetchedAt) || !quoteIsCurrent(q.observedAt, Date.now(), 29_999)) return null;
  return roundTrip(entry, exit.quote, {
    inputMint: USDC_MINT, outputMint: entry.outputMint, amountRaw: entry.inAmount, slippageBps: entry.slippageBps,
  });
}

/** Market questions are read-only. Never substitute a chart for a named token,
 * a single-pool model for a Jupiter fill, or a buy route for an exit. */
export async function marketAdvice(params: {
  runner: AgentToolRunner; topic: MarketTopic; selected: SolanaPool | null; symbol?: string;
  usd?: number; vi: boolean; signal?: AbortSignal;
}) {
  const { runner, topic, selected, usd, vi, signal } = params;
  const tr = (a: string, b: string) => vi ? a : b;
  const symbol = params.symbol ?? selected?.baseSymbol;
  if (!symbol || !/^\$?[a-z0-9_]{1,20}$/i.test(symbol)) return tr("Hãy chọn đúng pool Solana.", "Select a Solana pool first.");
  const onChart = selected && selected.baseSymbol.toUpperCase() === symbol.toUpperCase();
  const selectedMint = selected?.baseMint;
  if (onChart && !isTrustedPoolForBaseSymbol(selected, symbol)) {
    return tr("Không dùng giá của pool này. Có dấu hiệu sai danh tính hoặc dữ liệu thiếu. Kiểm tra lại mint ",
      "Pool identity or data checks failed. Verify this mint before using any price ") + selectedMint;
  }
  if (!onChart || topic === "pools") {
    await runner.searchCoinGeckoPools({ query: symbol });
    signal?.throwIfAborted();
  }
  const pools = runner.evidence.pools.filter(p => isTrustedPoolForBaseSymbol(p, symbol));
  const pool = onChart ? selected : selectBestPoolForSymbol(pools, symbol);
  if (!pool) {
    if (new Set(pools.map(p => p.baseMint)).size > 1) return new AmbiguousMint(symbol).describe(vi);
    return new MissingMarketEvidence(symbol).describe(vi);
  }
  runner.evidence.primaryPool = pool;
  const id = { address: pool.address, base: pool.baseMint, quote: pool.quoteMint };
  const heading = pool.baseSymbol + "/" + pool.quoteSymbol + " · " + pool.dexName + "\nMint " + id.base;
  if (topic === "pools") {
    const same = pools.filter(p => p.baseMint === id.base).sort((a, b) => b.reserveUsd - a.reserveUsd);
    if (same.length < 2) return heading + "\n" + tr("Chưa có hai pool cùng mint để so sánh.", "Need two pools for the same mint to compare.");
    return [heading, "CoinGecko / GeckoTerminal · TVL · Vol 24h", ...same.slice(0, 4).map(p =>
      p.dexName + " " + p.baseSymbol + "/" + p.quoteSymbol + " " + p.address.slice(0, 6) + "… · " +
      formatUsdCompact(p.reserveUsd) + " · " + formatUsdCompact(p.volume24hUsd))].join("\n");
  }
  if (topic === "history") {
    await runner.analyzeOhlcvVolatility90d({ poolAddress: pool.address, spotPrice: pool.priceUsd });
    const vol = runner.evidence.volatility;
    if (!vol || !runner.evidence.ohlcvSource || /cached|fallback/i.test(runner.evidence.ohlcvSource)) {
      return heading + "\n" + tr("Thiếu nến mới để tính biến động.", "Insufficient fresh candles to estimate volatility.");
    }
    return heading + "\n" + runner.evidence.ohlcvSource + " · " + vol.candleCount +
      tr(" nến × ", " candles × ") + (vol.intervalSeconds / 3600) + "h" +
      tr(" · Sụt giảm đỉnh–đáy ", " · Peak-to-trough drawdown ") + pct(vol.maxDrawdown90dPct) +
      tr(" · Biến động quy năm ", " · Annualized volatility ") + pct(vol.sigmaAnnualPct);
  }
  const withQuote = topic === "exit" || topic === "liquidity";
  if (withQuote && !usd) return tr("Bạn muốn kiểm tra bao nhiêu USDC cho ", "What USDC size should I check for ") + symbol + "?";
  const [selectedData] = await Promise.all([
    runner.observe("pool_evidence", "CoinGecko · " + symbol, () => selectedEvidence(id)),
    topic === "risk" ? runner.inspectTokenAndOnChainRisk({ poolAddress: id.address, mint: id.base, symbol }).catch(() => null) : null,
    withQuote && usd ? runner.checkJupiterExecution({ outputMint: id.base, amountUsd: usd, poolReserveUsd: pool.reserveUsd, feeBps: pool.feeTierBps ?? undefined }) : null,
  ]);
  signal?.throwIfAborted();
  const buy = withQuote && usd ? plannerBuyQuote(runner.evidence.jupiter, id.base, usd) : null;
  const trip = buy ? await runner.observe("jupiter_exit", "Jupiter · " + symbol + " → USDC", () => exitQuote(buy)) : null;
  signal?.throwIfAborted();
  const assessment = evaluateMarket(id, [], selectedData, [], Date.now());
  const token = id.base === SOL_MINT ? "wSOL" : pool.baseSymbol;
  const lines = [heading];
  if (withQuote && usd) {
    if (trip && buy && quoteIsCurrent(buy.observedAt, Date.now(), 29_999)) {
      lines.push("Jupiter · " + usd + " → " + formatQuoteAtoms(trip.returnedRaw, 6) + " USDC (" +
        formatQuoteAtoms(trip.deltaRaw, 6, true) + " · " + formatQuoteDelta(trip.changePct) + "). " +
        tr("Hai báo giá, chưa trừ phí mạng.", "Two quotes, excluding network fees."));
      if (buy.effectivePriceUsd && pool.priceUsd > 0) {
        lines.push(tr("Mua so với giá pool ", "Buy vs pool price ") +
          formatQuoteDelta((buy.effectivePriceUsd / pool.priceUsd - 1) * 100) + " · 1 USDC ≈ $1");
      }
    } else lines.push(tr("Thiếu báo giá Jupiter hai chiều khớp số lượng. Chưa tính được chi phí thoát.", "No matched two-way Jupiter quotes. Exit cost unknown."));
  }
  if (assessment.pool) {
    const p = assessment.pool;
    const sources = [p.source, assessment.holders?.source, assessment.tape?.source];
    const label = [...new Set(sources.filter(Boolean).map(source =>
      source === "coingecko-pro" ? "CoinGecko Pro" : "GeckoTerminal"))].join(" / ");
    lines.push([label, new Date(p.observedAt).toISOString().slice(11, 19) + " UTC",
      p.reserve ? "TVL " + formatUsdCompact(p.reserve) : "TVL ?",
      p.activity.hourly !== null ? "Vol 1h " + formatUsdCompact(p.activity.hourly) : "Vol 1h ?"].join(" · "));
    if (assessment.holders && !assessment.common.some(s => s.kind === "top10")) lines.push("Top 10 · " + token + " " + pct(assessment.holders.top10));
  }
  if (assessment.common.length) {
    const warnings = assessment.common.map(s => warning(s, vi, token, assessment.tape?.count));
    lines.push(tr("Cảnh báo từ pool tham chiếu · ", "Reference pool warning · ") + warnings.join(" · "));
  }
  const risk = runner.evidence.risk;
  if (topic === "risk") {
    const rpc = risk?.onChain;
    if (rpc?.ok) lines.push("Solana RPC · " + rpc.tokenProgram +
      (rpc.mintAuthority ? tr(" · còn quyền phát hành", " · mint authority active") : "") +
      (rpc.freezeAuthority ? tr(" · còn quyền đóng băng", " · freeze authority active") : "") +
      (rpc.extensions.transferHook?.programId ? " · transfer hook" : "") +
      (rpc.extensions.permanentDelegate ? " · permanent delegate" : ""));
    else lines.push(tr("Thiếu kiểm tra mint qua RPC.", "Mint RPC check unavailable."));
    if (risk?.coingecko.isHoneypot) lines.push("CoinGecko · honeypot");
    if (risk?.unified.criticalAlerts.length) lines.push(risk.unified.criticalAlerts.slice(0, 2).join(" · "));
    lines.push(tr("Các tín hiệu này không chứng minh token an toàn hay lừa đảo.", "These signals cannot prove safety or fraud."));
  }
  if (assessment.incomplete) lines.push(tr("Dữ liệu thị trường chưa đủ.", "Market coverage is partial."));
  if (withQuote) lines.push(tr("TVL của pool không bảo đảm khớp lệnh. Tuyến Jupiter có thể khác.", "Pool TVL cannot guarantee a fill. Jupiter may route elsewhere."));
  return lines.join("\n");
}
