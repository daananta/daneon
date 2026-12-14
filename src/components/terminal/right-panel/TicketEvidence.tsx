"use client";

import { useState } from "react";
import { useLanguage } from "@/lib/i18n";
import { reviewSizeChoice, type SizeChoice } from "@/lib/market-risk/exit-review";
import { formatQuoteAtoms, formatQuoteDelta } from "@/lib/quote-display";
import type { ComparisonRow } from "@/lib/round-trip-quotes";
import { MarketEvidence } from "./MarketEvidence";
import { OrderSizeComparison, type SizeProps } from "./OrderSizeComparison";
import { useMarketEvidence } from "./useMarketEvidence";

type Props = Omit<SizeProps, "onChoose"> & Pick<ComparisonRow, "entry" | "exit"> & {
  onChoose: (amount: string) => void;
};

export function TicketEvidence({ entry, exit, onChoose, ...props }: Props) {
  const { t } = useLanguage();
  const { market, quoteSymbol } = props;
  const { intent, quoteDecimals } = market.request;
  const [choice, setChoice] = useState<SizeChoice | null>(null);
  const report = useMarketEvidence(market, [{ entry, exit }]);
  const check = choice && reviewSizeChoice(choice, intent, exit?.returnedRaw ?? null, report.sizes[0].exposure);
  // Changing the amount manually must not revive an earlier comparison on undo.
  if (choice && !check) setChoice(null);

  return <>
    {choice && check && (
      <div data-testid="size-recheck" role="status" className="space-y-0.5 border-t border-border pt-1.5 text-[11px] text-zinc-400">
        <p>{t("Bán lại lúc chọn", "Sell-back at selection")}{" "}
          <span className="font-mono text-zinc-200">{formatQuoteAtoms(choice.returnedRaw, quoteDecimals)} {quoteSymbol}</span>
        </p>
        {choice.costBps !== null && <p className={check.now === true ? "text-zinc-300" : "text-amber-300"}>
          {check.now === null ? t("Chưa xác minh chi phí", "Cost unverified")
            : !check.now ? check.before ? t("Chi phí vừa vượt ngưỡng", "Cost crossed limit") : t("Vượt ngưỡng chi phí", "Over cost limit")
            : t("Chi phí trong ngưỡng", "Within cost limit")} · {choice.costBps / 100}%
          {check.now === false && exit && formatQuoteDelta(exit.changePct, choice.costBps) !== formatQuoteDelta(exit.changePct) &&
            <span className="font-mono"> ({formatQuoteDelta(exit.changePct, choice.costBps)})</span>}
        </p>}
        {check.tvl && choice.capBps !== null && <p className={check.tvl === "fits" ? "text-zinc-300" : "text-amber-300"}>
          {check.tvl === "unknown" ? t("Chưa xác minh trần TVL", "TVL cap unverified")
            : check.tvl === "over" ? t("Vượt trần TVL", "Over TVL cap") : t("Trong trần TVL", "Within TVL cap")} · {choice.capBps / 100}%
        </p>}
      </div>
    )}
    <MarketEvidence market={market} report={report} compact />
    <OrderSizeComparison {...props} onChoose={(amount, reference) => {
      setChoice(reference);
      onChoose(amount);
    }} />
  </>;
}
