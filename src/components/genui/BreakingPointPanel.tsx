"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_CLOCK_SKEW_MS } from "@/lib/clock-skew";
import { useLanguage } from "@/lib/i18n";
import { breakingPoints, lossLimit, type Boundary, type ReserveScenario } from "@/lib/strategy-ir/breaking-points";
import { resolveKnownMint } from "@/lib/strategy-ir/formula-helpers";
import { marketRead } from "@/lib/market-risk/query";
import { fresh } from "@/lib/market-risk/policy";
import { DAY_SEC, touchCount } from "@/lib/market-risk/threshold-history";
import type { KaminoReference } from "@/lib/market-risk/kamino-reference";
import type { ThresholdEvidence } from "@/lib/market-risk/provider";
import type { StrategyContext } from "./StrategyInsights";
import { parseLocaleNumber } from "@/lib/format";
import { ageLabel, pct, sourceLabel, usd } from "./insight-format";

type Props = StrategyContext & { now: number };
type Terms = NonNullable<ReturnType<typeof breakingPoints>>["terms"][number];

type Preview = ReserveScenario & { slot: number; observedAt: number };
function LoanTerms({ loan, now: clock, matched, apply }: {
  loan: Terms; now: number; matched: boolean; apply: (next: Preview) => void;
}) {
  const { t } = useLanguage();
  const collateral = loan.reference;
  const enabled = !!collateral && matched;
  const query = useQuery({ ...marketRead<KaminoReference>("kamino", { collateral: collateral ?? "" }), enabled });
  const now = Math.max(clock, query.dataUpdatedAt);
  const live = enabled && query.data?.collateral === collateral && fresh(query.data.observedAt, now) && !query.isError
    ? query.data : null;
  const rpc = live?.rpc;
  const threshold = rpc?.thresholdPct;
  const differs = threshold != null && threshold !== loan.threshold;
  const comparison = useMemo(() => differs && threshold ? loan.compareThreshold(threshold) : null,
    [differs, loan, threshold]);
  const over = live && loan.ltv > live.maxLtvPct;
  return (
    <div className="space-y-1 rounded-lg border border-border px-2.5 py-2 text-[11px] text-zinc-400">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium text-zinc-200">{loan.label}</div>
        {live && rpc && !loan.applied && collateral && <button type="button" data-testid="use-live-reserve"
          onClick={() => apply({ leg: loan.id, collateral, thresholdPct: rpc.thresholdPct,
            borrowApyPct: live.borrowApyPct, observedAt: live.observedAt, slot: rpc.slot })}
          className="rounded border border-accent/40 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent/20">
          {t("Thử thông số Kamino", "Use live parameters")}
        </button>}
      </div>
      <div>{loan.applied ? t("Kịch bản thử", "Preview") : t("Mô hình", "Model")} · LTV {loan.ltv ?? "—"}% · {t("Ngưỡng thanh lý", "Liq. threshold")} {loan.threshold ?? "—"}% · APR {loan.apr == null ? "—" : +loan.apr.toFixed(4)}%</div>
      {live && rpc ? <>
        <div>Kamino Main Market · {ageLabel(live.observedAt, now)} · Max LTV {+live.maxLtvPct.toFixed(3)}% · USDC APY {live.borrowApyPct.toFixed(2)}%</div>
        <div>Solana RPC · {t("Ngưỡng thanh lý", "Liq. threshold")} {threshold}% · Slot {rpc.slot}</div>
        {comparison && <div className="rounded bg-surface-2 px-2 py-1.5 text-zinc-200" data-testid="reserve-scenario">
          {t("Nếu chỉ đổi ngưỡng thanh lý", "Changing only the liquidation threshold")} · {threshold}%
          <p className="font-mono text-amber-200">{usd(comparison.price)} · {pct(comparison.shock)}</p>
          <p className="text-zinc-400">HF × {threshold}/{loan.threshold} ≤ 1 · {t("Giữ nguyên APR và kỳ hạn mô hình", "Model APR and horizon held fixed")}</p>
        </div>}
        {rpc.stake && <div>Jito · 1 jitoSOL ≈ {rpc.stake.solPerToken} SOL · Epoch {rpc.stake.epoch}
          <div>{t("Tỷ lệ tài sản của stake pool trước phí. Không phải báo giá bán.",
            "Pool backing per token before fees. Not a sell quote.")}</div></div>}
        {(differs || over) && <div className="text-amber-300">{over ? t("LTV vượt mức tham chiếu. ", "LTV above reference. ") : ""}
          {differs && t("Ngưỡng on-chain khác mô hình. ", "On-chain threshold differs. ")}
          {t("Không dùng mức HF này để đặt lệnh.", "Do not trade on this modeled HF.")}</div>}
        <details>
          <summary className="cursor-pointer">{t("Địa chỉ dự trữ", "Reserve accounts")}</summary>
          <div className="break-all font-mono">{live.reserve}<br/>{live.debtReserve}</div>
        </details>
      </> : <div className="text-amber-200">{enabled && query.isFetching ? t("Đang đọc Kamino…", "Reading Kamino…") :
        t("Chưa đối chiếu được khoản vay này với dữ liệu mới.", "No fresh reserve match for this loan.")}</div>}
    </div>
  );
}

export function BreakingPointPanel({ spec, evaluated, market, pool, now: clock }: Props) {
  const { locale, t } = useLanguage();
  const [limit] = useState(() => lossLimit(spec, evaluated.scope));
  const [draft, setDraft] = useState(String(limit.usd));
  const [loss, setLoss] = useState(limit.usd);
  const [selected, setSelected] = useState<Preview>();
  const panel = useRef<HTMLDivElement>(null);
  const preview = selected && fresh(selected.observedAt, Math.max(clock, selected.observedAt)) ? selected : undefined;
  const entered = parseLocaleNumber(draft, locale);
  const valid = entered !== null && entered > 0;
  const scan = useMemo(() => pool && spec.evaluatedSpotMint && pool.baseMint !== spec.evaluatedSpotMint
    ? null : breakingPoints(spec, evaluated.values, market, loss, preview), [pool, spec, evaluated.values, market, loss, preview]);
  const params = { pool: pool?.address ?? "", mint: pool?.baseMint ?? "", quote: pool?.quoteMint ?? "" };
  const matched = !!params.mint && params.mint === spec.evaluatedSpotMint;
  const enabled = !!scan && matched && !!params.pool && !!params.quote && params.pool === spec.swapTargetPoolAddress;
  const query = useQuery({ ...marketRead<ThresholdEvidence>("thresholds", params), enabled });
  const now = Math.max(clock, query.dataUpdatedAt);
  const returned = query.data?.pool;
  const data = enabled && !query.isError && returned?.address === params.pool && returned.base === params.mint &&
    returned.quote === params.quote ? query.data : null;
  const spot = data?.pool.price && fresh(data.pool.observedAt, now) ? data.pool.price : null;
  // Receipt-time normalization can move an observation just before UTC midnight only when real skew exists.
  const rawHistory = data?.history as (NonNullable<ThresholdEvidence["history"]> & { clockSkewMs?: number }) | null | undefined;
  const obsDay = rawHistory ? Math.floor(rawHistory.observedAt / (DAY_SEC * 1000)) * DAY_SEC : 0;
  const effectiveSkewMs =
    typeof rawHistory?.clockSkewMs === "number"
      ? Math.max(0, Math.min(MAX_CLOCK_SKEW_MS, rawHistory.clockSkewMs))
      : MAX_CLOCK_SKEW_MS;
  const skewedDay = rawHistory ? Math.floor((rawHistory.observedAt + effectiveSkewMs) / (DAY_SEC * 1000)) * DAY_SEC : 0;
  const hist = rawHistory && fresh(rawHistory.observedAt, now, 300_000) &&
    (rawHistory.through === obsDay || rawHistory.through === skewedDay) ? rawHistory : null;
  const label = (kind: Boundary["kind"]) => kind === "loss" ? t("Chạm trần lỗ", "Loss limit") :
    kind === "health" ? t("Mô hình thanh lý · HF ≤ 1", "Modeled liquidation · HF ≤ 1") : t("Chạm biên LP", "LP range edge");
  if (!scan && preview) return <button type="button" onClick={() => setSelected(undefined)} className="p-4 text-amber-300">
    {t("Không tính được kịch bản Kamino. Trở lại mô hình", "Kamino scenario unavailable. Return to model")}</button>;
  if (!scan) return <p className="p-4 text-amber-300">{t("Không đủ giá hoặc công thức để xác định ngưỡng.", "Missing anchor or unsupported stress formulas.")}</p>;
  return (
    <div ref={panel} data-testid="breakdown-panel" className="space-y-2 p-3">
      {selected && <div role="status" className="rounded-lg border border-accent/30 bg-accent/5 px-2.5 py-2">
        {preview ? <>
          <b>{t("Đang thử Kamino", "Kamino preview")} · {preview.collateral} · Slot {preview.slot}</b>
          <p className="mt-1 text-[11px] text-zinc-300">{t("Ngưỡng", "Threshold")} {preview.thresholdPct}% · APY {preview.borrowApyPct.toFixed(3)}% · {t(
            "Giữ APY cố định, quy đổi sang lãi đơn tương đương theo kỳ hạn. Chỉ áp dụng trong bảng này.",
            "Constant APY converted to equivalent simple interest over this horizon. Applies only to this panel.")}</p>
        </> : <p>{t("Dữ liệu Kamino đã cũ. Đã trở về mô hình.", "Kamino data expired. Showing the model again.")}</p>}
        <button type="button" data-testid="reset-reserve" className="mt-1 py-0.5 text-accent" onClick={() => setSelected(undefined)}>
          {preview ? t("Về mô hình ban đầu", "Return to model") : t("Đóng", "Dismiss")}</button>
      </div>}
      <form onSubmit={e => { e.preventDefault(); if (valid) setLoss(entered); }} className="flex flex-wrap items-end justify-between gap-2">
        <label className="flex flex-col gap-0.5 text-zinc-400">{t("Trần lỗ thử nghiệm", "Test loss limit")} · USD
          <span className="flex items-center gap-1.5">
            <input data-testid="loss-limit" inputMode="decimal" maxLength={18} aria-invalid={!valid} value={draft}
              onChange={e => setDraft(e.target.value)} className="w-36 rounded border border-border bg-surface-0 px-2 py-1 font-mono text-sm tabular-nums text-white aria-invalid:border-amber-400" />
            <button type="submit" disabled={!valid || entered === loss} className="rounded border border-accent/40 bg-accent/10 px-3 py-1 text-xs font-medium text-accent disabled:opacity-50">{t("Thử", "Test")}</button>
          </span>
        </label>
        <div className="text-zinc-400">{scan.balanced && t("Cân bằng · ", "Balanced · ")}
          {scan.horizon && <>{scan.horizon} {t("ngày", "days")} · </>}{t("Trần", "Limit")} <b className="font-mono text-zinc-200">{usd(loss)}</b>
        </div>
      </form>
      {!valid && <p className="text-amber-300">{t("Nhập số USD dương.", "Enter a positive USD amount.")}</p>}
      <p className="text-[11px] leading-snug text-zinc-400">
        {limit.assumed && loss === limit.usd && t("Mặc định 10% vốn lúc mở. ", "Defaults to 10% of opening capital. ")}
        {t("Chỉ thử trên phân bổ hiện tại. Không đổi chiến lược.", "Tests the current allocation. Your plan stays unchanged.")}
      </p>
      <div className="space-y-1 rounded-lg bg-surface-2 px-2.5 py-2 text-[11px] text-zinc-400">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <b className="text-zinc-200">{t("Giá pool", "Pool spot")} · {spot ? usd(spot) : "—"}</b>
          {spot && data && <span>{sourceLabel(data.pool.source)} · {ageLabel(data.pool.observedAt, now)}</span>}
        </div>
        {hist ? (
          <div className="flex flex-wrap justify-between gap-1">
            <span>{sourceLabel(hist.source)} · {hist.bars.length}/90 {t("ngày", "days")} · {ageLabel(hist.observedAt, now)}</span>
            <span className="text-zinc-200">σ {t("năm", "annual")} {hist.sigma == null ? "—" : hist.sigma.toFixed(2) + "%"}</span>
          </div>
        ) : <p>{enabled && query.isFetching ? t("Đang đọc nến ngày…", "Reading daily candles…") :
          t("Chưa có nến ngày mới khớp pool và cặp mint. Không tính số lần chạm.", "Fresh daily candles unavailable for this pool and mint pair. Touch counts omitted.")}</p>}
        {enabled && (!hist || !spot) && !query.isFetching &&
          <button type="button" className="text-accent" onClick={() => void query.refetch()}>{t("Tải lại dữ liệu", "Refresh market data")}</button>}
      </div>
      <div aria-live="polite" className="divide-y divide-border rounded-lg border border-border">
        {scan.points.map((point, i) => {
          const hits = hist && point.shock !== 0 ? touchCount(hist.bars, point.price, point.shock < 0 ? "down" : "up") : null;
          return (
            <div data-testid={"boundary-" + point.kind} key={i} className="flex flex-wrap items-start justify-between gap-x-2 px-2.5 py-1.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-1.5 font-medium">
                  <span>{label(point.kind)}</span>
                  {point.label && <span className="break-words text-[11px] font-normal text-zinc-400">· {point.label}</span>}
                </div>
                <div className="text-[11px] text-zinc-400">PnL {usd(point.pnl)}{hits != null && hist && <> · {hits}/{hist.bars.length} {t("ngày chạm", "days touched")}</>}</div>
              </div>
              <div className="ml-auto text-right font-mono">
                <div className={point.kind === "range" ? "text-amber-200" : "text-red-300"}>
                  {point.shock === 0 ? t("Đã chạm ở 0%", "Hit at 0%") : pct(point.shock)}</div>
                <div>{usd(point.price)}</div>
                {spot && spot !== market.spotPrice && <div className="text-[10.5px] text-zinc-400">{pct(100 * (point.price / spot - 1))} {t("từ pool", "from pool")}</div>}
              </div>
            </div>);
        })}
        {scan.missing.map((r, i) => <p key={i} className="px-2.5 py-1.5 text-zinc-400">{label(r.kind)} {r.label} · {t("Chưa chạm trong khoảng thử", "No breach sampled")}</p>)}
      </div>
      {scan.terms.map(loan => <LoanTerms key={loan.id} loan={loan} now={now} apply={next => {
        setSelected(next);
        panel.current?.scrollIntoView({ block: "start" });
      }}
        matched={enabled && (params.mint === resolveKnownMint("SOL") || params.mint === resolveKnownMint("jitoSOL"))} />)}
      <details className="text-[11px] text-zinc-400">
        <summary className="cursor-pointer text-xs font-medium text-accent">{t("Công thức và giới hạn", "Methods and limits")}</summary>
        <div className="mt-2 space-y-2">
          {hist && <p>{t("Đếm ngày có đáy ≤ mốc giảm hoặc đỉnh ≥ mốc tăng. Đây là so sánh giá, không phải lịch sử thanh lý.",
            "Counts daily lows ≤ downside levels or highs ≥ upside levels. These are price touches, not liquidations.")}</p>}
          <p>{t("Từ 0%, thử hai chiều −95% đến +100%, mỗi bước 1 điểm %, chia đôi 18 lần quanh lần chạm đầu mỗi chiều. Có thể bỏ sót biến động giữa hai mẫu. Giá mốc = giá khóa hoặc giá cập nhật × (1 + sốc/100).",
            "Scan from 0% to −95% and +100% in 1 pp steps. Bisect each first observed crossing 18 times. Brief breaches can be missed. Level = anchor × (1 + shock/100).")}</p>
          <p>{t("So sánh PnL cuối kỳ với −trần lỗ. Mô hình đặt phí LP về 0 cho cả kỳ khi chạm hoặc vượt biên. Không mô phỏng đường đi giá, trượt giá và phí mạng.",
            "End-of-horizon PnL ≤ −limit. Modeled LP fees drop to zero for the entire horizon at or outside either edge. No intraday paths, slippage or network fees.")}</p>
          {scan.terms.length > 0 && <p>{t("HF = giá trị thế chấp × ngưỡng thanh lý / dư nợ. APR trong mô hình và APY Kamino khác cách tính lãi. Dữ liệu dự trữ chỉ để so sánh. Vị thế thực còn phụ thuộc oracle, nhóm tài sản và các khoản nợ khác.",
            "HF = collateral value × liquidation threshold / debt. Modeled APR and Kamino APY differ in compounding. Reserve data is a reference. Actual positions depend on oracles, elevation groups and other debt.")}</p>}
          {hist && <p>σ = SD(log(Cₜ/Cₜ₋₁)) × √365 · {hist.pairs} {t("cặp ngày liên tiếp, tối thiểu 14. Chỉ dùng ngày UTC đã đóng.", "consecutive daily pairs, minimum 14. Closed UTC days only.")}</p>}
          {enabled && <p className="break-all font-mono">Pool · {params.pool}</p>}
        </div>
      </details>
    </div>
  );
}
