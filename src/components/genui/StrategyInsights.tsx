"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Crosshair, X } from "lucide-react";
import { z } from "zod";
import { useLanguage } from "@/lib/i18n";
import type { EvaluatedGenUiApp, GenUiAppSpec } from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";
import { fresh } from "@/lib/market-risk/policy";
import { BreakingPointPanel } from "./BreakingPointPanel";
import { KpiMathPanel } from "./KpiMathPanel";
import { ageLabel, sourceLabel, usd } from "./insight-format";

export type PriceEvidence = { source: string | null; observedAt: number | null; live: boolean };
export type InsightTarget = "break" | { widget: number; item: number };
export type StrategyContext = {
  spec: GenUiAppSpec;
  pool: SolanaPool | null;
  market: Record<string, number>;
  evaluated: EvaluatedGenUiApp;
};
type Props = StrategyContext & {
  priceEvidence?: PriceEvidence;
  target: InsightTarget | null;
  select: (target: InsightTarget | null) => void;
};

const snapshot = z.object({
  baseMint: z.string(), priceUsd: z.number().positive(), address: z.string(),
  observation: z.object({ source: z.enum(["coingecko-pro", "geckoterminal-public"]), observedAt: z.number().positive() }),
});

function Anchor({ spec, market, priceEvidence, now }: Props & { now: number }) {
  const { t } = useLanguage();
  const stored = snapshot.safeParse(spec.strategySource?.market?.primaryPool).data;
  const model = stored && stored.priceUsd === market.spotPrice && stored.baseMint === spec.evaluatedSpotMint &&
    (!spec.swapTargetPoolAddress || spec.swapTargetPoolAddress === stored.address) ? stored.observation : null;
  const read = priceEvidence ?? model;
  const current = priceEvidence?.live && fresh(priceEvidence.observedAt ?? 0, now);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-1 border-b border-border bg-surface-2/50 px-4 py-2 text-[11px] text-zinc-400">
      <span>{current ? t("Giá cập nhật", "Live anchor") : priceEvidence?.live ? t("Giá cũ", "Stale anchor") : t("Giá khóa", "Locked anchor")}
        {" · "}<b className="font-mono text-zinc-100">{spec.evaluatedSpotSymbol} {usd(market.spotPrice)}</b></span>
      <span>{sourceLabel(read?.source)} · {ageLabel(read?.observedAt, now) ?? t("Chưa rõ thời điểm", "Time unknown")}</span>
    </div>
  );
}

function InsightDialog({ title, dismiss, children }: { title: string; dismiss: () => void; children: ReactNode }) {
  const { t } = useLanguage();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} aria-labelledby={id} data-testid="strategy-insight" onCancel={dismiss}
      onKeyDown={e => e.stopPropagation()} onClick={e => { if (e.target === e.currentTarget) dismiss(); }}
      className="fixed inset-0 m-auto w-[min(608px,calc(100vw-20px))] max-w-none overflow-hidden rounded-xl border border-white/15 bg-surface-1 p-0 text-zinc-200 shadow-2xl backdrop:bg-black/70">
      <div className="flex max-h-[min(88dvh,780px)] flex-col text-xs leading-relaxed">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-2">
          <h2 id={id} className="text-sm font-semibold">{title}</h2>
          <button type="button" aria-label={t("Đóng", "Close")} onClick={dismiss} className="rounded p-2 hover:bg-white/10">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain daneon-scroll">{children}</div>
      </div>
    </dialog>, document.body);
}

function OpenInsight(props: Props) {
  const { t } = useLanguage();
  const { target, select } = props;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(timer);
  }, []);
  if (!target) return null;
  return (
    <InsightDialog title={target === "break" ? t("Tìm ngưỡng rủi ro", "Find my breaking point") : t("Xem phép tính", "Show your math")}
      dismiss={() => select(null)}>
      {props.market.spotPrice > 0 && props.spec.evaluatedSpotSymbol && !props.spec.widgets.some(w => w.type === "holdings-audit") && <Anchor {...props} now={now} />}
      {target === "break" ? <BreakingPointPanel {...props} now={now} /> :
        <KpiMathPanel {...props} target={target} now={now} />}
    </InsightDialog>
  );
}

export function StrategyInsights(props: Props) {
  const { t } = useLanguage();
  const { spec, evaluated, target, select } = props;
  const widget = spec.widgets.findIndex(w => w.type === "kpi-grid" && w.items.length);
  const hasScenario = spec.strategySource && spec.evaluatedSpotSymbol && evaluated.scope.capitalUsd > 0 &&
    ("netPnlUsd" in evaluated.scope || "balShockPnl" in evaluated.scope);
  if (widget < 0 && !hasScenario) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-border bg-surface-1 px-3 py-1 text-[11px]">
      {hasScenario && <button type="button" data-testid="breaking-points" aria-haspopup="dialog" onClick={() => select("break")}
        className="flex min-h-8 items-center gap-1.5 font-medium text-amber-200 hover:text-amber-100">
        <Crosshair className="size-3.5" aria-hidden />{t("Tìm ngưỡng rủi ro", "Find my breaking point")}
        <ArrowUpRight className="size-3" aria-hidden />
      </button>}
      {widget >= 0 && <button type="button" data-testid="show-math" aria-haspopup="dialog" onClick={() => select({ widget, item: 0 })}
        className="ml-auto flex min-h-8 items-center gap-1.5 font-medium text-accent hover:underline">
        <span className="font-mono">ƒx</span> {t("Xem phép tính", "Show your math")}
      </button>}
      {target && <OpenInsight {...props} />}
    </div>
  );
}
