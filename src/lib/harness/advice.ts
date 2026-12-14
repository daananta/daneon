import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue } from "@/lib/genui-engine";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { sameOnChainAsset } from "@/lib/strategy-ir/assets";
import { denied, type Intent } from "./intent";
import type { ActiveStrategy } from "./strategy-context";

export type MarketTopic = "exit" | "liquidity" | "risk" | "history" | "pools" | "overview";
export type AdviceTopic = "execution" | "liquidation" | "hodl" | "replay" | "simple" | "range" | "ltv" | "reason" | "shock" | "analysis" | "unknown";

export function classify(t: Intent): { advice?: AdviceTopic; market?: MarketTopic } {
  const s = t.text;
  const question = /^(?:why|what|how|can |does |is |explain|tell me|tai sao|vi sao|giai thich|lieu |neu |if )|\?|thi sao|bao nhieu|la gi\b/.test(s);
  const analysis = /\b(?:chi (?:muon )?phan tich|analysis only|just (?:analy[sz]e|explain)|only (?:analy[sz]e|analysis)|chua (?:muon )?(?:tao|giao dich)|don't (?:build|create)|do not (?:build|create))\b/.test(s);
  if (/\b(?:ky (?:giao dich|lenh|tx)|gui lenh|dat lenh|thuc thi|thuc hien giao dich|mua ngay|ban ngay di|giao dich that|sign|execute|submit|send (?:this|the) (?:tx|transaction)|place (?:a |the )?order|buy now|sell now)\b/.test(s)
      && !/\b(?:sell back|after buying|sau khi mua)\b/.test(s)) return { advice: "execution" };
  if (/\b(?:rebalance|tai can bang|kiem toan vi|audit (?:my |the )?wallet)\b/.test(s) && !question && !analysis) return {};
  if (/\b(?:ban (?:lai )?ngay|ban lai|mua roi ban|chi phi thoat|round[ -]?trip|exit cost|sell (?:it |them )?(?:right away|back|immediately|after)|buy and sell)\b/.test(s)) return { market: "exit" };
  if (/\b(?:compare|so sanh)\b.*\b(?:pools?|cac pool)\b/.test(s) && !t.replay && !t.loss) return { market: "pools" };
  if (t.target && /\bis \$?[a-z][a-z0-9_]{1,19} safe\b/.test(s)) return { market: "risk" };
  if (/\b(?:scam|honeypot|rug pull|lua dao|token security|co an toan|is (?:this|it) safe|top ?10|holders?|rui ro token|fake token|gia mao|kiem tra token)\b/.test(s)) return { market: "risk" };
  if (/\b(?:thanh khoan|liquidity|slippage|truot gia|price impact|depth)\b/.test(s) &&
      !/\b(?:wallet|vi |rebalance|can bang|provide liquidity|cung cap thanh khoan)\b/.test(s) && !t.replay) return { market: "liquidity" };
  if (/\b(?:volatility|drawdown|do bien dong|sut giam|ohlcv)\b/.test(s) && !t.replay && !t.stake) return { market: "history" };
  if (/\b(?:beginner|simple terms|simpler|simplify|eli5|nguoi moi|don gian|de hieu)\b/.test(s)) return { advice: "simple" };
  if (question || analysis) {
    if (t.ltv !== undefined && /\b(?:what if|neu|if|gia su)\b/.test(s)) return { advice: "ltv" };
    if (/%/.test(s) && /\b(?:apy|apr|rates?|lai suat|reserve|du phong|ltv)\b/.test(s)) return { advice: "unknown" };
    if (/\b(?:gia thuc te|thuc te|khac|differ|reliable|real|limitations?|unrealistic|accuracy|live)\b/.test(s) && t.replay) return { advice: "replay" };
    if (/\b(?:hodl|impermanent loss|ton that tam thoi|divergence)\b/.test(s) && !t.replay) return { advice: "hodl" };
    if (/\b(?:thanh ly|liquidat\w*|health factor|ltv)\b/.test(s) && !/\b(?:what if|neu|if)\b.*%/.test(s)) return { advice: "liquidation" };
    if (/\b(?:khoang gia|bien do|khung gia|range|band)\b/.test(s)) return { advice: "range" };
    if (/%/.test(s) && (/\b(?:crash|fall\w*|shock|drop\w*|rise\w*|s[ou]c|giam|tang|down|up|mat|s[aou]p)\b/.test(s) || /[+-]\d/.test(s))) return { advice: "shock" };
    if (/\b(?:tai sao|vi sao|why|giai thich|explain)\b/.test(s)) return { advice: "reason" };
    if (analysis) return t.target || /\b(?:token nay|this token|this pool)\b/.test(s) ? { market: "overview" } : { advice: "analysis" };
    if (question && !/^(?:build|lap|tao|simulate|mo phong|backtest|run )/.test(s)) return { advice: "unknown" };
  }
  if (t.blockedBuy || denied(s, "sell|ban|giao dich|execute|sign|tao")) return { advice: "analysis" };
  if (/^(?:phan tich|analy[sz]e|review|kiem tra|check)\b/.test(s) && !t.capital && !t.replay && !/\b(?:wallet|vi)\b/.test(s)) return { market: "overview" };
  return {};
}

export function advice(topic: AdviceTopic, t: Intent, ctx: ActiveStrategy | undefined, vi: boolean) {
  const tr = (a: string, b: string) => vi ? a : b;
  if (topic === "execution") return tr(
    "Chat chỉ phân tích và mô phỏng. Chưa đặt lệnh hoặc ký giao dịch. Muốn giao dịch thật, hãy kiểm tra mint, số lượng và báo giá mới trong Swap rồi tự xác nhận trong ví.",
    "Chat can analyze and simulate. No order was placed or signed. For a real swap, review the mint, size and fresh quote in Swap, then confirm it yourself in your wallet.");
  if (topic === "analysis") return tr("Mình sẽ chỉ phân tích. Bạn muốn xem thanh khoản, dấu hiệu rủi ro hay mức lỗ khi giá giảm? Chưa tạo chiến lược.",
    "Analysis only. Should I check liquidity, token risks or the downside of a price drop? No strategy created.");
  const noPlan = tr("Hãy chọn một bảng mô phỏng trong phiên này để mình dùng đúng slider và giá gốc. Nếu phiên đã hết hạn, hãy tạo lại bảng.",
    "Select a single simulation from this session so I can use its sliders and price snapshot. Recreate it if the session expired.");
  const s = ctx?.spec;
  const ev = ctx && evaluateGenUiApp(ctx.spec, ctx.values, buildGenUiMarketContext(ctx.evidence.primaryPool));
  const v = ev?.scope;
  const loans = ctx?.ir.legs.filter(l => l.kind === "borrow") ?? [];
  const lp = ctx?.ir.legs.find(l => l.kind === "clmm-lp");
  const stamp = ctx ? tr("Mô phỏng", "Simulation") + " · " + new Date(ctx.at).toISOString().slice(11, 19) + " UTC" : "";
  const usd = (x: number) => formatGenUiValue(x, "usd");
  const signed = (x: number) => formatGenUiValue(x, "usd_signed");
  const ph = ev?.widgets.find(w => w.type === "historical-backtest");
  if (topic === "replay") return tr(
    "Backtest dùng các mốc giá lịch sử. Nến không cho biết đầy đủ đường giá trong kỳ, phần phí bạn thực nhận, độ trượt khi khớp, phí mạng hay chi phí tái cân bằng. Nếu thiếu nến hoặc giá quy đổi thì chưa thể kết luận.",
    "Replay uses sampled prices. Candles miss the intrabar path, your share of fees, execution slippage, network fees and rebalancing costs. Missing candles or conversion prices limit what can be inferred.")
    + (ph?.points.length ? "\n" + ph.source + " · " + ph.points.length + tr(" mốc giá.", " observations.") : "");
  if (topic === "hodl") return tr(
    "LP tự đổi tỷ trọng khi giá chạy. Nếu token tăng, bạn còn ít token tăng giá hơn người giữ nguyên. Phí có thể chưa bù phần chênh lệch đó dù số USD cuối kỳ vẫn cao hơn vốn ban đầu.",
    "LP rebalances as the price moves. On a rally you hold fewer units of the rising asset. Fees may not cover that gap even when your ending USD value is above your starting capital.")
    + (ph?.points.length ? "\n" + ph.source + " · LP " + usd(ph.finalStrategyUsd) + " · HODL " + usd(ph.finalBenchmarkUsd) + " · Δ " + signed(ph.alphaVsHodlUsd) : "");
  if (topic === "liquidation") {
    const why = tr("Khi tài sản thế chấp giảm giá hoặc nợ tăng vì lãi, tỷ lệ nợ trên tài sản thế chấp tăng. Trong mô hình, HF ≤ 1 báo nguy cơ thanh lý.",
      "Falling collateral or accrued interest increases debt relative to collateral. In this model HF ≤ 1 signals liquidation risk.");
    if (!ctx || !v) return why + " " + noPlan;
    if (!loans.length) return tr("Bảng này không có khoản vay. Bạn vẫn có thể mất vốn khi giá giảm.", "This plan has no borrowing. Prices can still fall and reduce your capital.");
    return why + "\n" + stamp + " · " + loans.map(l => {
      const hf = v[l.id + "_hf"], liq = v[l.id + "_liq"];
      return [l.protocol, "LTV " + (v.ltvPct ?? v[l.id + "_ltvPct"] ?? l.ltvPct) + "%",
        ...(Number.isFinite(hf) ? ["HF " + hf.toFixed(2)] : []),
        ...(liq > 0 ? [tr("Giá thanh lý ước tính cuối kỳ ", "Estimated horizon liquidation price ") + usd(liq)] : [])].join(" · ");
    }).join("\n") + tr(". Kiểm tra ngưỡng thực tế trên giao thức.", ". Check the protocol's actual threshold.");
  }
  if (!ctx || !s || !ev || !v || ev.formulaErrors.length) return noPlan;
  if (topic === "range") {
    if (!lp) return tr("Bảng này không có vị thế LP.", "This plan has no LP position.");
    const range = v.rangePct ?? v[lp.id + "_rangePct"];
    const band = range ? "±" + range + "%" : "−" + (v.lowerRangePct ?? lp.lowerPct) + "% / +" + (v.upperRangePct ?? lp.upperPct) + "%";
    return lp.baseAsset + "/" + lp.quoteAsset + " " + band + tr(
      " là biên đang dùng trong bảng. Biên hẹp tập trung vốn nhưng dễ ra ngoài vùng nhận phí. Chưa có phép tối ưu chứng minh đây là biên tốt nhất.",
      " is the current modeled range. A narrower band concentrates liquidity but may stop earning fees sooner. No optimization establishes this as the best range.");
  }
  if (topic === "ltv") {
    const ltvPct = t.ltv;
    const slider = s.inputs.find(i => i.key === "ltvPct");
    const clarify = tr("Chọn một bảng có một khoản vay và nêu một LTV trong giới hạn thanh trượt.",
      "Select a simulation with one loan and specify one LTV within the slider limits.");
    if (loans.length !== 1 || !slider || !ltvPct || ltvPct < slider.min || ltvPct > slider.max ||
        t.text.split("%").length !== 2 || t.noBorrow || t.capital || t.days !== undefined) return clarify;
    const sim = evaluateGenUiApp(s, { ...ctx.values, ltvPct }, buildGenUiMarketContext(ctx.evidence.primaryPool));
    const hf = sim.scope[loans[0].id + "_hf"];
    if (sim.values.ltvPct !== ltvPct || sim.formulaErrors.length || ![hf, v.totalDebtUsd, sim.scope.totalDebtUsd].every(Number.isFinite)) return clarify;
    return [stamp + " · LTV " + v.ltvPct + "% → " + ltvPct + "%",
      tr("Nợ cuối kỳ ", "Horizon debt ") + usd(v.totalDebtUsd) + " → " + usd(sim.scope.totalDebtUsd) + " · HF " + hf.toFixed(2),
      hf <= 1 ? tr("Có nguy cơ thanh lý.", "Liquidation risk.") : "",
      tr("Giữ nguyên các thanh trượt.", "Sliders unchanged.")].filter(Boolean).join("\n");
  }
  if (topic === "shock") {
    const pct = /([-+−]?\d+(?:[.,]\d+)?)\s*%/.exec(t.text)?.[1]?.replace("−", "-");
    const input = s.inputs.find(i => i.key === "shockPct");
    const direction = /\b(?:giam|down|crash|drop\w*|fall\w*|mat|sap)\b/.test(t.text) ? -1 : 1;
    if (!pct || !input || t.text.split("%").length !== 2 || !s.evaluatedSpotSymbol ||
        (t.target && !sameOnChainAsset(t.target, s.evaluatedSpotSymbol))) return tr("Hãy nêu một mức sốc cho tài sản chính của bảng.", "Specify one shock for this plan's primary asset.");
    const shockPct = /^[+-]/.test(pct) ? Number(pct.replace(",", ".")) : direction * Number(pct.replace(",", "."));
    if (!Number.isFinite(shockPct) || shockPct < -90 || shockPct > 300) return tr("Ngoài biên mô phỏng ", "Outside the modeled range ") + "−90% … +300%.";
    // Do not silently clamp an explicitly requested shock to the slider minimum.
    // Recompile a temporary scenario against the same snapshot and verify it.
    const scenario = shockPct < input.min || shockPct > input.max ? compileStrategyIR({
      ...ctx.ir, shockRange: { minPct: Math.floor(Math.min(shockPct, input.min)), maxPct: Math.ceil(Math.max(shockPct, input.max)) },
    }, ctx.evidence, { targetLocale: vi ? "vi" : "en" }).spec : s;
    if (!scenario.mathAudit?.verified) return noPlan;
    const sim = evaluateGenUiApp(scenario, { ...ctx.values, shockPct }, buildGenUiMarketContext(ctx.evidence.primaryPool));
    const { netEquityUsd, netPnlUsd, totalDebtUsd } = sim.scope;
    if (sim.values.shockPct !== shockPct || sim.formulaErrors.length || ![netEquityUsd, netPnlUsd, totalDebtUsd].every(Number.isFinite)) return noPlan;
    const hfs = loans.map(l => sim.scope[l.id + "_hf"]).filter(Number.isFinite);
    return [stamp + " · " + s.evaluatedSpotSymbol + " " + shockPct + "% · " + v.horizonDays + tr(" ngày", "d"),
      tr("Vốn ròng ", "Equity ") + usd(netEquityUsd) + " · PnL " + signed(netPnlUsd),
      tr("Nợ ", "Debt ") + usd(totalDebtUsd) + (hfs.length ? " · HF " + Math.min(...hfs).toFixed(2) : ""),
      hfs.some(h => h <= 1) ? tr("Có nguy cơ thanh lý. PnL chưa tính xử lý thanh lý.", "Liquidation risk. PnL excludes liquidation settlement.")
        : tr("Giữ nguyên các slider. Đây là kịch bản giả định.", "Sliders unchanged. This is a hypothetical scenario.")].join("\n");
  }
  if (topic === "unknown") return tr("Bạn muốn kiểm tra điều gì trên bảng? Mình có thể giải thích rủi ro, thử một mức giảm giá hoặc kiểm tra chi phí thoát lệnh.",
    "Which part should I check? I can explain risks, stress a price drop or check exit costs.");
  const simple = topic === "simple";
  const capital = v.capitalQty !== undefined ? v.capitalQty + " " + ctx.ir.capital.symbol : usd(v.capitalUsd);
  return [tr("Vốn ", "Capital ") + capital + ".", loans.length
    ? tr("Bạn vay dựa trên tài sản thế chấp. Giá giảm thì khoản nợ vẫn còn.", "You borrow against collateral. The debt remains if prices fall.") + " LTV " + (v.ltvPct ?? loans[0].ltvPct) + "%."
    : tr("Không có nợ vay. Giá tài sản vẫn có thể giảm.", "No debt. Asset prices can still fall."),
    lp ? tr("LP nhận phí trong vùng giá và có thể thua giữ nguyên token.", "LP earns fees in range and may trail simply holding the tokens.") : "",
    !simple ? tr("Bảng mô phỏng các ràng buộc đã chọn. Chưa so sánh đủ phương án để khẳng định tối ưu.", "This models the selected constraints. Alternatives have not been ranked for optimality.") : ""].filter(Boolean).join(" ");
}
