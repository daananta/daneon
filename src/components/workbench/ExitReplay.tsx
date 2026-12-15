"use client";

import { useEffect, useState, type RefObject } from "react";
import { ArrowRight, Check, ChevronRight, ExternalLink, History, X } from "lucide-react";
import { CoinGeckoIcon } from "@/components/ui/CoinGeckoIcon";
import { useLanguage } from "@/lib/i18n";
import { withinCostLimit } from "@/lib/order-size-comparison";
import { formatQuoteAtoms } from "@/lib/quote-display";
import { MARKET } from "@/lib/market-risk/policy";
import type { PoolReplay } from "@/lib/replay/pool-limit";
import type { PunchReplay } from "@/lib/replay/punch";
import { safeLocalStorageSet } from "@/store/workbenchStore";
import styles from "./ExitReplay.module.css";

const HIDE_KEY = "daneon_hide_punch_replay_v1";
export type ReplayData = { pool: PoolReplay; price: PunchReplay };
const INITIAL_LIMIT = 60;
const limits = [20, INITIAL_LIMIT, 75];
const percent = (bps: number) => (bps / 100).toFixed(2) + "%";
const cost = (quote: PunchReplay["first"]) => Number(quote.cost).toFixed(2) + "%";
const money = (usd: number) => usd.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const stamp = (at: number) => new Date(at).toISOString().slice(11, 19);

function openReplay(node: HTMLDialogElement | null) {
  if (node && !node.open) node.showModal();
}

function clearReplayQueryParam() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("replay") !== "exit") return;
    url.searchParams.delete("replay");
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, "", next || "/");
  } catch {
    // Ignore history API restrictions
  }
}

function initiallyHidden() {
  try { return window.localStorage.getItem(HIDE_KEY) === "1"; }
  catch { return false; }
}

type Props = {
  recording: ReplayData;
  dialog: RefObject<HTMLDialogElement | null>;
  onViewOrder: () => void;
};

export function ExitReplay({ recording: { pool, price }, dialog, onViewOrder }: Props) {
  const { t, locale } = useLanguage();
  const [hidden, setHidden] = useState(initiallyHidden);
  const [scene, setScene] = useState<"size" | "price">("size");
  const [session, setSession] = useState(0);
  const first = pool.rows[0];
  const pricing = scene === "price";
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("replay") === "exit") openReplay(dialog.current);
  }, [dialog]);
  const date = (at: number) => new Date(at).toLocaleDateString(locale === "vi" ? "vi-VN" : "en-GB",
    { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const spend = formatQuoteAtoms(first.spent, 6) + " USDC";
  const headline = t(`Vì sao cảnh báo lệnh ${spend}?`, `Why flag a ${spend} swap?`);
  const hide = () => {
    clearReplayQueryParam();
    setHidden(true);
    safeLocalStorageSet(HIDE_KEY, "1");
  };
  const label = (at: number) => <span className={styles.recorded}><History size={13} aria-hidden />
    {t("Bản ghi", "Replay")} · {date(at)}</span>;

  return <>
    {!hidden && <section data-testid="replay-strip" className={styles.strip}>
      <button type="button" aria-haspopup="dialog" className={styles.preview}
        data-testid="open-replay" onClick={() => openReplay(dialog.current)}>
        <span className={styles.lead}>
          <span className={styles.meta}><b className={styles.mobileBrand}>DaNeon</b>{label(pool.at)}<span>Punch/SOL</span></span>
          <strong>{headline}</strong>
        </span>
        <span className={styles.signal}>
          <span>Jupiter · {t("Chi phí", "Cost")}</span>
          <b><strong>{Number(first.cost).toFixed(2)}%</strong> {t(`dưới trần ${percent(pool.costBps)}`, `< ${percent(pool.costBps)} limit`)}</b>
        </span>
        <ChevronRight aria-hidden size={16} className={styles.divider} />
        <span className={styles.signal}>
          <span>CoinGecko · TVL<span className={styles.extra}>{t(" pool bán", " share")}</span></span>
          <b><em>{Number(first.share).toFixed(4)}%</em> {t(`vượt trần ${percent(pool.capBps)}`, `> ${percent(pool.capBps)} cap`)}</b>
        </span>
        <span className={styles.action}>{t("Xem lại", "See why")} <ArrowRight size={15} aria-hidden /></span>
      </button>
      <button type="button" className={styles.close} aria-label={t("Ẩn bản ghi", "Hide replay")}
        data-testid="hide-replay" onClick={hide}><X size={16} aria-hidden /></button>
    </section>}

    <dialog ref={dialog} className={styles.dialog} aria-labelledby="replay-heading" data-testid="exit-replay"
      onKeyDown={event => event.stopPropagation()}
      onClose={() => { clearReplayQueryParam(); setScene("size"); setSession(id => id + 1); }}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div>
        <div className={styles.top}>
          <div className={styles.meta}><strong>DaNeon</strong>{label(pricing ? price.first.at : pool.at)}<span>Punch/SOL{pricing && " · " + spend}</span></div>
          <button className={styles.close} type="button" aria-label={t("Đóng", "Close")}
            onClick={() => dialog.current?.close()}><X size={18} aria-hidden /></button>
        </div>
        <div className={styles.scenes} role="group" aria-label={t("Chọn bản ghi", "Choose recording")}>
          <button type="button" data-testid="scene-size" aria-pressed={!pricing} onClick={() => setScene("size")}>
            {t("01  Giới hạn pool", "01  Pool limits")}
          </button>
          <button type="button" data-testid="scene-price" aria-pressed={pricing} onClick={() => setScene("price")}>
            {t(`02  Giá sau ${price.seconds} giây`, `02  Quote refresh · ${price.seconds}s`)}
          </button>
        </div>
        <h2 id="replay-heading">{pricing
          ? t(`Chỉ ${cost(price.first)}, sao phải kiểm tra lại?`, `Why recheck a ${cost(price.first)} round trip?`)
          : headline}</h2>
        {pricing ? <Requote r={price} /> : <PoolLimit key={session} r={pool} />}
        <footer>
          <p>{t("Báo giá Jupiter đã lưu, chưa tính phí mạng hay trượt giá khi khớp. Không đặt lệnh.",
            "Recorded Jupiter quotes before network fees and execution slippage. No trade placed.")}{" "}
            <a className="inline-flex items-center gap-1.5 whitespace-nowrap align-middle underline underline-offset-2" href="https://www.coingecko.com/en/api"
              rel="noopener noreferrer" target="_blank"><CoinGeckoIcon size={14} />Powered by CoinGecko API</a>
          </p>
          <button type="button" onClick={() => {
            clearReplayQueryParam();
            dialog.current?.close();
            hide();
            onViewOrder();
          }} data-testid="replay-to-order">{t("Xem phiếu lệnh hiện tại", "View current order")} <ArrowRight size={15} aria-hidden /></button>
        </footer>
      </div>
    </dialog>
  </>;
}

function Requote({ r }: { r: PunchReplay }) {
  const { t } = useLanguage();
  const [limit, setLimit] = useState(INITIAL_LIMIT);
  const fits = (q: PunchReplay["first"]) => withinCostLimit(r.spendRaw, q.returnedRaw, limit) === true;
  const volume = "−" + Math.abs(r.changePct).toFixed(2) + "%";
  return <>
    <div className={styles.market}>
      <div>
        <a href={`https://www.geckoterminal.com/solana/pools/${r.pool}`} target="_blank" rel="noreferrer">
          CoinGecko Pro · PumpSwap <ExternalLink size={12} aria-hidden /></a>
        <h3>{t("Khối lượng 1h tại pool bán", "1h volume in the exit pool")} <em>{volume}</em></h3>
        <p>{t(`DaNeon cảnh báo khi khối lượng giảm từ ${MARKET.changePct}%. Kiểm tra lại giá bán trước khi mua.`,
          `A ${MARKET.changePct}% drop triggers a DaNeon alert. Recheck the exit before buying.`)}</p>
      </div>
      <div className={styles.bars}>
        {[{ name: t("TB 5h trước", "Prior 5h avg"), value: r.baseline, warn: false },
          { name: t("1h qua", "Last hour"), value: r.hourly, warn: true }].map(({ name, value, warn }) =>
          <div key={name}><span>{name} <b>{money(value)}</b></span>
            <i aria-hidden data-tone={warn ? "warn" : undefined}
              style={{ width: (r.baseline > 0 ? Math.min(100, Math.max(0, (value / r.baseline) * 100)) : 0) + "%" }} /></div>)}
      </div>
    </div>
    <div className={styles.control}>
      <h3>{t("Thử trần chi phí", "Test a cost limit")}</h3>
      <div role="group" aria-label={t("Trần chi phí bản ghi", "Replay cost limit")}>
        {limits.map(bps => <button key={bps} type="button" aria-pressed={limit === bps}
          onClick={() => setLimit(bps)}>{percent(bps)}</button>)}
      </div>
    </div>
    <div className={styles.prices}>
      {[r.first, r.next].map((q, i) => <div key={q.at}>
        <span>{i ? `+${r.seconds}s` : t("Ban đầu", "Initial")} · {stamp(q.at)} UTC</span>
        <div className={styles.cost}><strong>{cost(q)}</strong>
          <b data-fit={fits(q)}>{fits(q) ? <><Check size={13} aria-hidden />{t("Đạt", "Within")}</> : t("Vượt trần", "Over limit")}</b>
        </div>
        <div>{t("Bán lại", "Sell back")} <b>{formatQuoteAtoms(q.returnedRaw, 6)}</b> USDC</div>
        <span>{q.route}</span>
      </div>)}
    </div>
    <p className={styles.result} role="status" data-testid="replay-result">
      {!fits(r.first) ? t("Cả hai báo giá đều vượt trần.", "Both quotes exceed this limit.")
        : fits(r.next) ? t("Cả hai báo giá đều đạt. Cảnh báo khối lượng ban đầu vẫn còn.",
          "Both quotes fit. The original volume alert still stands.")
        : t("Ban đầu đạt. Sau khi kiểm tra lại, chi phí đã vượt trần.",
          "The first quote fit. The recheck went over budget.")}
    </p>
    <details className={styles.math}>
      <summary>{t("Xem phép tính và nguồn", "Show the math and sources")}</summary>
      <p>CoinGecko Pro · ({money(r.hourly)} ÷ {money(r.baseline)} − 1) × 100 ≈ {volume}.
        {" "}{t("So sánh với trung bình mỗi giờ của 5 giờ trước.", "Compared with the hourly average of the preceding five hours.")}</p>
      {[r.first, r.next].map(q => <p key={q.at}>Jupiter · Slot {q.slot}<br />
        (1 − {formatQuoteAtoms(q.returnedRaw, 6)} ÷ {formatQuoteAtoms(r.spendRaw, 6)}) × 100 = {q.cost}%</p>)}
      <p>{t("Tuyến bán đã đổi. Không thể kết luận khối lượng giảm gây ra thay đổi giá. Chặng BisonFi chưa được xác minh.",
        "The sell route changed. Volume alone cannot explain the price change. The BisonFi hop was unverified.")}</p>
    </details>
  </>;
}

function PoolLimit({ r }: { r: PoolReplay }) {
  const { t } = useLanguage();
  const [capped, setCapped] = useState(true);
  const matches = r.rows.filter(row => row.costFits && (!capped || row.tvl === "fits"));
  const first = r.rows[0];
  const size = formatQuoteAtoms(first.spent, 6);
  const cap = percent(r.capBps);
  const sharePct = Number(first.share);
  const share = sharePct.toFixed(4) + "%";
  const capPct = r.capBps / 100;
  const capBarPct = sharePct > 0 ? Math.min(100, Math.max(0, (capPct / sharePct) * 100)) : 0;
  return <>
    <div className={styles.market}>
      <div>
        <a href={`https://www.geckoterminal.com/solana/pools/${r.pool}`} target="_blank" rel="noreferrer">
          CoinGecko Pro · Meteora DLMM <ExternalLink size={12} aria-hidden /></a>
        <h3>{t("TVL pool bán", "Sell pool TVL")} <em>{money(r.reserve)}</em></h3>
        <p>{t(`Lệnh ${size} USDC chiếm ${share} TVL. Trần bạn thử là ${cap} mỗi pool bán.`,
          `${size} USDC is ${share} of this pool. The example caps each sell pool at ${cap}.`)}</p>
      </div>
      <div className={styles.bars}>
        <div><span>{t("Tỷ lệ lệnh", "Order share")} <b>{share}</b></span>
          <i aria-hidden data-tone="warn" style={{ width: "100%" }} /></div>
        <div><span>{t("Trần TVL", "TVL cap")} <b>{cap}</b></span>
          <i aria-hidden style={{ width: capBarPct + "%" }} /></div>
      </div>
    </div>
    <div className={styles.control}>
      <h3>{t("Trần chi phí", "Cost limit")} {percent(r.costBps)}</h3>
      <div role="group" aria-label={t("Thử bộ lọc", "Test a filter")}>
        <button type="button" data-testid="cost-only" aria-pressed={!capped} onClick={() => setCapped(false)}>
          {t("Chỉ chi phí", "Cost only")}
        </button>
        <button type="button" data-testid="with-cap" aria-pressed={capped} onClick={() => setCapped(true)}>
          {t("+ Trần TVL", "+ TVL cap")}
        </button>
      </div>
    </div>
    <table className={styles.sizes}>
      <thead><tr><th>USDC</th><th>{t("Chi phí", "Cost")}</th><th>{t("Tỷ lệ TVL", "TVL share")}</th><th>{t("Kết quả", "Result")}</th></tr></thead>
      <tbody>{r.rows.map(row => <tr key={row.spent}>
        <th>{formatQuoteAtoms(row.spent, 6)}</th><td>{Number(row.cost).toFixed(2)}%</td>
        <td>{Number(row.share).toFixed(4)}%</td>
        <td data-fit={matches.includes(row)}>{!row.costFits ? t("Vượt trần phí", "Over cost limit")
          : !capped ? t("Đạt chi phí", "Cost fits") : row.tvl === "over" ? t("Vượt trần TVL", "Over TVL cap")
          : row.tvl === "unknown" ? t("Chưa rõ", "Unknown") : t("Đạt", "Fits")}</td>
      </tr>)}</tbody>
    </table>
    <p role="status" className={styles.result} data-testid="pool-result">
      {matches.length}/{r.rows.length} · {capped
        ? t(`${size} USDC đạt trần chi phí nhưng vượt trần TVL.`, `${size} USDC fits on cost but exceeds the TVL cap.`)
        : t(`Chỉ ${size} USDC đạt trần chi phí. Thử thêm trần TVL.`,
          `Only ${size} USDC fits on cost. Try adding the TVL cap.`)}
    </p>
    <details className={styles.math}>
      <summary>{t("Xem phép tính và nguồn", "Show the math and sources")}</summary>
      <p>Jupiter · Slot {first.slot} · (1 − {formatQuoteAtoms(first.returned, 6)} ÷ {size}) × 100 = {first.cost}%</p>
      <p>CoinGecko Pro · {stamp(r.at)} UTC · {size} ÷ {r.reserve} × 100 ≈ {first.share}%</p>
      <p>{t("Tuyến bán đi qua Meteora và BisonFi. Chỉ riêng Meteora đã vượt trần. Không dùng dự trữ ước tính của BisonFi. Giả định 1 USDC ≈ 1 USD.",
        "The sell route crosses Meteora and BisonFi. Meteora alone exceeds the cap. BisonFi reserve estimates are excluded. Assumes 1 USDC ≈ $1.")}</p>
    </details>
  </>;
}
