"use client";

import { grossFeeApr, lpFeeReference } from "@/lib/market-risk/pool-fees";
import type { SolanaPool } from "@/lib/types";
import { z } from "zod";
import { useLanguage } from "@/lib/i18n";
import { traceKpi } from "@/lib/strategy-ir/math-trace";
import { ageLabel, sourceLabel, usd } from "./insight-format";
import type { InsightTarget, StrategyContext } from "./StrategyInsights";

type FeePool = Pick<SolanaPool, "feeObservation" | "feeTierBps" | "volume24hUsd" | "reserveUsd">;

function FeeReference({ pool, now }: { pool: FeePool; now: number }) {
  const { t } = useLanguage();
  const fee = pool.feeObservation;
  const bps = fee ? pool.feeTierBps : null;
  const gross = grossFeeApr(pool.volume24hUsd, pool.reserveUsd, bps);
  const rpc = fee?.source === "orca-rpc" ? fee : null;
  return <div data-testid="fee-reference" className="space-y-1">
    <p>{t("Phí giao dịch", "Trading fee")} · <b className="font-mono text-zinc-200">{bps == null
      ? "—" : bps + " bps"}</b> · {rpc
        ? "Solana RPC · Slot " + rpc.slot + " · " + (ageLabel(rpc.observedAt, now) ?? "—")
        : fee?.source === "pool-field" ? t("Dữ liệu pool", "Pool field")
        : fee?.source === "pool-label" ? t("Từ tên pool", "Pool label") : t("Chưa có dữ liệu", "Unavailable")}</p>
    {rpc?.adaptive && <p>{t("Phí biến đổi · cơ sở", "Adaptive fee · base")} {rpc.baseBps} bps</p>}
    <p>{t("APR phí gộp ước tính", "Est. gross fee APR")} · {gross == null ? "—" : gross.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%"}</p>
    {gross == null ? <p>{t("Thiếu phí cố định hoặc dữ liệu pool. Kiểm tra giả định APR ở trên.",
      "Fixed fee or pool data unavailable. See APR assumptions above.")}</p> :
      <p>{t("Khối lượng 24h", "24h volume")} × bps/10,000 ÷ TVL × 365 × 100% · {t(
        "Trước phí giao thức. Lợi suất vị thế còn phụ thuộc vùng giá.", "Before protocol fees. Position yield depends on range.")}</p>}
  </div>;
}

type Props = StrategyContext & {
  target: Exclude<InsightTarget, "break">;
  select: (target: InsightTarget | null) => void;
  now: number;
};
const compact = (value: number) => value.toLocaleString("en-US", { maximumSignificantDigits: 10 });
const CALC_TOKEN_LABELS: Record<string, string> = {
  usd: "USD",
  pct: "%",
  apr: "APR",
  apy: "APY",
  ltv: "LTV",
  hf: "health factor",
  lp: "LP",
  pnl: "PnL",
  sol: "SOL",
  usdc: "USDC",
  bal: "balanced",
  val: "value",
  cap: "capital",
  col: "collateral",
  qty: "quantity",
  liq: "liquidation",
  sr: "shock ratio",
  il: "impermanent loss",
  roi: "ROI",
  est: "est.",
  kamino: "Kamino",
  jito: "Jito",
  orca: "Orca",
  raydium: "Raydium",
  meteora: "Meteora",
  jupiter: "Jupiter",
};
function humanizeCalcKey(key: string): string {
  const parts = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([a-zA-Z])(\d)/g, "$1 $2")
    .replace(/_/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return key;
  return parts
    .map((part, idx) => {
      const mapped = CALC_TOKEN_LABELS[part.toLowerCase()];
      if (mapped) return idx === 0 ? mapped[0].toUpperCase() + mapped.slice(1) : mapped;
      return idx === 0 ? part[0].toUpperCase() + part.slice(1) : part.toLowerCase();
    })
    .join(" ");
}
const quote = z.object({
  fetchedAt: z.string(), quote: z.object({ source: z.literal("jupiter-live"), outputMint: z.string(),
    slippageBps: z.number().int().nonnegative(), contextSlot: z.number().int().positive().nullable() }),
});
const rpc = z.object({
  mint: z.string(), poolAddress: z.string(),
  onChain: z.object({ ok: z.literal(true), mint: z.string(), slot: z.number().int().positive().nullish(),
    tokenProgram: z.enum(["spl-token", "token-2022"]), fetchedAt: z.string() }),
});

function References({ spec, pool, now }: Props) {
  const { t } = useLanguage();
  const holdings = spec.widgets.find(w => w.type === "holdings-audit");
  if (holdings?.type === "holdings-audit") {
    const balance = holdings.balance;
    return (
      <div className="space-y-1 rounded-lg bg-surface-2 p-3 text-[11px] text-zinc-400">
        <h3 className="text-zinc-200">{t("Số dư ban đầu", "Opening balances")} · {holdings.walletLabel}</h3>
        {balance ? <p>{balance.source === "mainnet-rpc" ? "Solana RPC" : t("Ví Demo", "Demo wallet")}
          {" · "}{ageLabel(balance.observedAt, now) ?? "—"}
          {balance.source === "mainnet-rpc" && <> · {t("Slot thấp nhất", "Earliest slot")} {balance.slot ?? "—"}</>}</p>
          : <p>{t("Thiếu thời điểm ghi nhận số dư.", "Balance timestamp unavailable.")}</p>}
        <p>{t("Slot chỉ áp dụng cho số dư ví. Giá USD và báo giá bán có thể khác thời điểm.",
          "Slot applies to balances only. USD marks and exit quotes can be from different times.")}</p>
      </div>
    );
  }
  const market = spec.strategySource?.market;
  const jup = quote.safeParse(market?.jupiter).data;
  const risk = rpc.safeParse(market?.risk).data;
  const mint = spec.evaluatedSpotMint;
  const deposits = spec.executionSteps?.filter(step => step.action === "lp") ?? [];
  const matched = pool && mint && pool.baseMint === mint && pool.address === spec.swapTargetPoolAddress;
  const age = (date?: string) => ageLabel(Date.parse(date ?? ""), now) ?? t("Chưa rõ thời điểm", "Time unknown");
  return (
    <div className="space-y-1.5 rounded-lg bg-surface-2 p-3 text-[11px] text-zinc-400">
      <h3 className="font-medium text-zinc-200">{t("Dữ liệu đối chiếu", "Reference data")}</h3>
      {matched && pool.observation ? <>
        <p>{sourceLabel(pool.observation.source)} · {ageLabel(pool.observation.observedAt, now) ?? "—"} · {pool.dexName} · {pool.baseSymbol}/{pool.quoteSymbol}</p>
        <p>TVL {usd(pool.reserveUsd)} · Vol 24h {pool.volume24hUsd == null ? "—" : usd(pool.volume24hUsd)}</p>
        {!deposits.length && <FeeReference pool={pool} now={now} />}
      </> : <p>{t("Chưa có thời điểm đọc pool khớp chiến lược.", "No timestamped pool match.")}</p>}
      {deposits.map(step => {
        const reference = lpFeeReference(step, [pool, ...(Array.isArray(market?.pools) ? market.pools : [])]);
        if (!reference) return <p key={step.id} className="text-amber-300">LP · {step.protocol} · {t(
          "Chưa khớp pool để đối chiếu phí. Kiểm tra APR giả định.",
          "No matching fee reference. Check the assumed APR.")}</p>;
        return <div key={step.id} className="space-y-1">
          {(!matched || reference.address !== pool.address) && <>
            <p>LP · {reference.dexId} · {step.outputSymbol} · {sourceLabel(reference.observation.source)} · {ageLabel(reference.observation.observedAt, now) ?? "—"}</p>
            <p>TVL {usd(reference.reserveUsd)} · Vol 24h {usd(reference.volume24hUsd)}</p>
            <p className="break-all font-mono">{reference.address}</p>
          </>}
          <FeeReference pool={reference} now={now} />
        </div>;
      })}
      {jup && jup.quote.outputMint === mint &&
        <p>Jupiter · {age(jup.fetchedAt)} · {t("Trượt giá", "Slippage")} {jup.quote.slippageBps} bps · Slot {jup.quote.contextSlot ?? "—"}</p>}
      {risk && risk.mint === mint && risk.onChain.mint === mint && risk.poolAddress === spec.swapTargetPoolAddress &&
        <p>Solana RPC · {age(risk.onChain.fetchedAt)} · {risk.onChain.tokenProgram} · Slot {risk.onChain.slot ?? "—"}</p>}
      {mint && <details className="break-all">
        <summary className="cursor-pointer text-zinc-300">Mint / Pool</summary>
        <p className="font-mono">{mint}</p><p className="font-mono">{spec.swapTargetPoolAddress ?? "—"}</p>
      </details>}
    </div>
  );
}

export function KpiMathPanel(props: Props) {
  const { spec, evaluated, target, select } = props;
  const { t } = useLanguage();
  const widget = spec.widgets[target.widget], actual = evaluated.widgets[target.widget];
  const item = widget?.type === "kpi-grid" && widget.items[target.item];
  const kpi = actual?.type === "kpi-grid" && actual.items[target.item];
  const trace = item && kpi && traceKpi(spec, evaluated.scope, item.formula, kpi.value);
  if (!trace || !kpi || !item) return <p className="p-4 text-amber-300">
    {t("Không tái tính được KPI từ đầu vào hiện tại. Hãy kiểm tra lại công thức.", "Cannot reproduce this KPI from current inputs. Check the formula.")}</p>;
  return (
    <div data-testid="math-panel" className="space-y-3 p-4">
      <select aria-label={t("Chọn chỉ số", "Choose metric")} value={target.widget + "/" + target.item}
        className="w-full min-w-0 rounded border border-border bg-surface-0 px-2 py-2 text-sm"
        onChange={e => { const [widget, item] = e.target.value.split("/").map(Number); select({ widget, item }); }}>
        {evaluated.widgets.map((w, wi) => w.type === "kpi-grid" && w.items.map((it, i) =>
          <option key={wi + "/" + i} value={wi + "/" + i}>{it.label}</option>))}
      </select>
      <section className="space-y-2 rounded-lg border border-border bg-surface-0 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-1.5">
          <strong className="font-mono text-xl text-zinc-50">{kpi.formatted}</strong>
          <span className="break-all font-mono text-[11px] text-zinc-400">{t("Giá trị gốc", "Raw value")} {kpi.value}</span>
        </div>
        <p className="break-words font-mono text-xs text-accent">{item.formula === trace.root ? "" : item.formula + " = "}{trace.root}</p>
        {trace.substituted !== trace.root && <p className="break-words font-mono text-[11px] text-zinc-400">= {trace.substituted}</p>}
      </section>
      {trace.operands.length > 0 && <section>
        <h3 className="mb-1 font-medium text-zinc-200">{t("Đầu vào và giả định", "Inputs and assumptions")}</h3>
        <dl className="divide-y divide-border">
          {trace.operands.map(row => <div key={row.key} className="flex flex-wrap items-center justify-between gap-x-2 py-1.5">
            <dt className="min-w-0 break-words">
              <div>{row.label || humanizeCalcKey(row.key)}</div>
              <div className="text-[10.5px] text-zinc-400">
                <span className="font-mono text-zinc-500">{row.key}</span>{" · "}
                {row.changed == null ? t("Ngữ cảnh mô hình", "Model context") : row.changed ? t("Đã chỉnh", "Edited") : t("Giá trị ban đầu", "Initial setting")}
              </div>
            </dt>
            <dd className="font-mono tabular-nums text-zinc-100" title={String(row.value)}>{compact(row.value)} {row.unit}</dd>
          </div>)}
        </dl>
      </section>}
      <p className="text-[11px] text-zinc-400">
        {t("Công thức dùng giá trị chưa làm tròn. Lãi suất và tỷ lệ cố định trong kịch bản là giả định. Dữ liệu đối chiếu không tự thay đổi chúng.",
          "Formulas use unrounded values. Scenario rates and fixed ratios are assumptions. Reference data does not update them automatically.")}
      </p>
      {trace.calculations.length > 0 && <details className="rounded-lg border border-border px-3 py-2">
        <summary className="cursor-pointer font-medium text-accent">{t("Từng bước tính", "Calculation steps")} · {trace.calculations.length}</summary>
        <div className="mt-2 divide-y divide-border break-words text-[11px]">
          {trace.calculations.map(row => <div key={row.key} className="py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="min-w-0">
                <span className="font-sans font-medium text-zinc-100">{humanizeCalcKey(row.key)}</span>
                <span className="ml-1.5 font-mono text-[10.5px] text-zinc-500">{row.key}</span>
              </span>
              <span className="font-mono font-medium tabular-nums text-zinc-100" title={String(row.value)}>
                = {compact(row.value)}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-zinc-400">{row.formula}</p>
          </div>)}
        </div>
      </details>}
      <References {...props} />
    </div>
  );
}
