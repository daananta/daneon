import type { GenUiAppSpec, GenUiWidgetSpec } from "@/lib/genui-engine";

/**
 * Bidirectional VI <-> EN dictionary for common GenUI preset titles, badges,
 * slider labels, widget headings, and scenario table columns so toggling the
 * header VI | EN switch cleanly translates persisted Micro-Apps & tabs live.
 */
const EXACT_PHRASE_PAIRS: ReadonlyArray<[string, string]> = [
  // Tab titles & badges
  ["Bàn 3 Chiến Lược", "3-Strategy Desk"],
  ["Bàn 3 Chiến Lược · Ngân Sách Lỗ", "3-Strategy Loss-Budget Desk"],
  ["3 Phương án", "3 Options"],
  ["Phẫu thuật Ví Demo $1K", "Demo $1K Wallet Surgery"],
  ["Phẫu thuật Ví", "Wallet Surgery"],
  ["Phẫu thuật toly.sol", "Surgery · toly.sol"],
  ["Ví Demo $1K", "Demo $1K Wallet"],
  ["RWA & Phòng vệ Vàng", "RWA & Gold Hedge"],
  ["Phòng vệ RWA", "RWA Hedge"],
  ["Backtest 90 ngày", "90d Backtest"],

  // Common slider & input labels
  ["Số vốn vào lệnh ($)", "Position Size ($)"],
  ["Quy mô vị thế ($)", "Position Size ($)"],
  ["Vốn đầu tư ($)", "Capital ($)"],
  ["Tổng vốn ($)", "Total Capital ($)"],
  ["Tổng vốn", "Total Capital"],
  ["Vốn LP ($)", "LP Capital ($)"],
  ["Vốn đưa vào LP", "LP Capital"],
  ["Vốn LP", "LP Capital"],
  ["Ngân sách lỗ tối đa ($)", "Max Loss Budget ($)"],
  ["Ngưỡng lỗ tối đa (-30%)", "Max Loss Budget (-30%)"],
  ["Kỳ hạn dòng tiền", "Cashflow Horizon"],
  ["Thời gian nắm giữ", "Holding Horizon"],
  ["Thời gian giữ", "Holding Period"],
  ["Mức cắt lỗ (%)", "Stop Loss (%)"],
  ["Cắt lỗ (%)", "Stop Loss (%)"],
  ["Mức chốt lời (%)", "Take Profit (%)"],
  ["Chốt lời (%)", "Take Profit (%)"],
  ["Phí trượt giá (%)", "Slippage Fee (%)"],
  ["Phí trượt giá", "Slippage Fee"],
  ["Biên khung giá (±%)", "Range Width (±%)"],
  ["Biên khung giá ± (%)", "Range Width ± (%)"],
  ["Biên khung LP (±%)", "LP Range Width (±%)"],
  ["Biên dưới LP (%)", "LP Lower Bound (%)"],
  ["Biên trên LP (%)", "LP Upper Bound (%)"],
  ["Biên dưới khung LP (-%)", "LP Lower Bound (-%)"],
  ["Biên trên khung LP (+%)", "LP Upper Bound (+%)"],
  ["Biên dưới LP", "LP Lower Bound"],
  ["Biên trên LP", "LP Upper Bound"],
  ["Biên dưới - (%)", "Lower Range - (%)"],
  ["Biên trên + (%)", "Upper Range + (%)"],
  ["Số ngày giữ LP", "LP Horizon (days)"],
  ["Kỳ hạn (ngày)", "Horizon (days)"],
  ["Kỳ hạn mô phỏng", "Horizon"],
  ["APR pool cơ sở", "Base Pool APR"],
  ["APR cơ sở pool", "Base Pool APR"],
  ["APR tham chiếu pool", "Pool Reference APR"],
  ["Phí LP dự kiến", "Est. LP Fees"],
  ["Lãi/Lỗ ròng LP", "LP Net PnL"],
  ["APR hiệu dụng", "Effective APR"],
  ["APR hiệu dụng LP", "Effective LP APR"],
  ["LP so với HODL", "LP vs HODL"],
  ["Giá sàn khung (Pa)", "Lower Bound (Pa)"],
  ["Giá trần khung (Pb)", "Upper Bound (Pb)"],
  ["Đa dạng hóa sang SOL+USDC", "Diversify to SOL+USDC"],
  ["Tỷ trọng USDC (%)", "USDC Share (%)"],
  ["Chuyển sang phòng thủ", "Shift to Defense"],
  ["Phân bổ sang SOL+PAXG", "Deploy to SOL+PAXG"],
  ["Tỷ trọng PAXG (%)", "PAXG Share (%)"],
  ["Kịch bản sốc giá", "Market Shock"],
  ["Biến động giá (%)", "Price Shock (%)"],
  ["Kịch bản biến động SOL", "SOL Shock Scenario"],
  ["Tổng giá trị ví ($)", "Wallet Value"],
  ["Tỷ trọng CLMM LP (%)", "CLMM LP Allocation"],
  ["Khiên USDC + PAXG (%)", "USDC + PAXG Shield"],
  ["Giá trị danh mục", "Portfolio Value"],
  ["PnL ròng", "Net PnL"],
  ["Tổng PnL", "Total PnL"],
  ["Tổng PnL (VND)", "Total PnL (VND)"],
  ["Đệm phòng thủ USDC", "USDC Reserve Buffer"],
  ["Cấu phần vốn ban đầu", "Initial Capital Breakdown"],
  ["Cấu phần vốn ban đầu ($)", "Initial Capital Breakdown ($)"],
  ["Tóm tắt chiến lược đa nhánh", "Multi-Branch Strategy Summary"],
  ["Danh mục kết hợp (gồm phí LP)", "Combined Plan (incl. LP Fees)"],
  ["Chiến lược LP + Phí", "LP + Fees Strategy"],
  ["LP + Phí (ròng)", "LP + Fees (Net)"],
  ["100% LP + Phí", "100% LP + Fees"],
  ["HODL (tỷ lệ đầu)", "HODL (Initial Split)"],
  ["Portfolio · kết hợp", "Combined Portfolio"],
  ["Danh mục kết hợp", "Combined Portfolio"],
  ["Giữ đệm phòng thủ USDC", "Hold USDC Reserve Buffer"],
  ["Mua Vàng phòng vệ PAXG", "Swap USDC → PAXG Gold Hedge"],
  ["Phí LP", "LP Fees"],
  ["LP ròng", "LP Net"],
  ["Mức sốc", "Shock"],
  [
    "Công thức Uniswap V3 / Orca Whirlpool hai phía không đòn bẩy; APR hiệu dụng chuẩn hóa theo khung ±20% và bão hòa mượt đơn điệu (<260%) để mọi mức mở rộng khung giá đều giảm APR và IL đúng kinh tế học CLMM.",
    "Unleveraged closed-form two-sided Uniswap V3 / Orca Whirlpool model; effective APR normalized to ±20% benchmark with smooth monotonic hyperbolic saturation (<260%) so widening bounds always lowers both APR and IL.",
  ],
  [
    "Phán quyết 6 tiêu chí từ CoinGecko Pro, Solana RPC và trượt giá thực Jupiter (quy đổi tham khảo 1 USD ≈ 25,400 VND).",
    "6-criteria verdict from CoinGecko Pro, Solana RPC, and live Jupiter slippage.",
  ],
  [
    "Phán quyết 6 tiêu chí từ CoinGecko Pro, Solana RPC và trượt giá thực Jupiter.",
    "6-criteria verdict from CoinGecko Pro, Solana RPC, and live Jupiter slippage.",
  ],

  // KPI & widget headings
  ["Chỉ số rủi ro & mục tiêu", "Risk & Target KPIs"],
  ["Tóm tắt rủi ro & lợi nhuận", "Risk & Reward Summary"],
  ["Lỗ tối đa tại SL", "Max Loss at SL"],
  ["Lãi ròng tại TP", "Net Profit at TP"],
  ["Chi phí trượt giá", "Slippage Cost"],
  ["Tỷ lệ R:R", "Risk / Reward"],
  ["Hiệu quả Tái cân bằng (Trước → Sau)", "Rebalance Impact (Before → After)"],
  ["PnL kịch bản Trước", "Scenario PnL Before"],
  ["PnL kịch bản Sau", "Scenario PnL After"],
  ["Tiền cứu được (vs ví cũ)", "Saved vs Original"],
  ["Chênh lệch kịch bản", "Scenario Delta"],
  ["Lệnh Swap tái cân bằng", "Rebalance Swap Size"],
  ["So sánh 3 Phương án theo Ngân sách chịu lỗ", "3-Option Loss-Budget Comparison"],
  ["So sánh Lãi/Lỗ ròng 3 Phương án theo cú sốc thị trường", "3-Option Net PnL Across Market Shocks"],
  ["So sánh Lãi/Lỗ ròng 3 Phương án (đã gồm phí LP)", "3-Option Net PnL Across Shocks (incl. LP fees)"],
  ["Tóm tắt Phương án Cân bằng (Khuyên dùng)", "Balanced Option Summary (Recommended)"],
  ["Dòng tiền dự kiến", "Est. Cashflow"],
  ["Lỗ kịch bản sập -30%", "Stress Loss (-30%)"],
  ["Lỗ giá khi sập -30% (chưa phí)", "Crash Price Loss (-30%, ex-fees)"],
  ["Khiên phòng thủ", "Defensive Shield"],
  ["Ngưỡng lỗ rất chặt so với quy mô vốn", "Very Tight Loss Budget vs Capital"],
  [
    "Trần lỗ hiện tại thấp hơn mức sàn phòng thủ tối thiểu — hệ thống đã tự hạ tỷ trọng LP xuống mức tối thiểu để giữ an toàn vốn.",
    "Current loss budget is below the minimum defensive floor — LP allocation has been automatically reduced to protect principal.",
  ],
  [
    "Khung rộng ±35%, giữ lỗ sập -30% dưới 62% ngân sách",
    "Wide ±35% band, caps -30% crash loss under 62% of budget",
  ],
  [
    "Tối ưu dòng tiền LP ±22% ngay sát trần lỗ cho phép",
    "Maximizes ±22% LP cashflow right inside your loss cap",
  ],
  [
    "Tập trung khung ±12% lấy phí cao nhất, rủi ro vượt trần lỗ",
    "Concentrated ±12% band for max fees, higher crash drawdown",
  ],
  [
    "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)",
    "⚠ Synthetic Fallback Series (OHLCV unavailable)",
  ],
  ["So sánh Trước vs Sau Tái cân bằng theo kịch bản thị trường", "Before vs After Rebalance Across Market Shocks"],
  ["Đường cong Lời/Lỗ: Sau vs Trước Tái cân bằng", "Payoff Curve: After vs Before Rebalance"],
  ["Backtest 90 ngày: Sau vs Trước tái cân bằng", "90d Backtest: Rebalanced vs Original Wallet"],
  ["Cơ cấu ví Sau tái cân bằng (Crypto + Vàng PAXG + USDC)", "Post-Rebalance Wallet Split (Crypto + PAXG Gold + USDC)"],
  ["Sau tái cân bằng (PAXG + USDC)", "After Rebalance (PAXG + USDC)"],
  ["Sau tái cân bằng", "After Rebalance"],
  ["Trước tái cân bằng", "Before Rebalance"],
  ["Giữ nguyên ví ban đầu", "Original Wallet"],
  ["Nhóm tài sản biến động", "Volatile Crypto"],
  ["Vàng RWA (PAXG)", "RWA Gold (PAXG)"],
  ["USDC / Stablecoin", "USDC / Stablecoins"],
  ["USDC dự phòng", "USDC Reserve"],

  // Strategy option names
  ["An toàn", "Conservative"],
  ["Cân bằng", "Balanced"],
  ["Tối ưu phí", "Max Fee Yield"],

  // Table headers & axis labels
  ["Biến động giá", "Price Shock"],
  ["Sốc giá", "Shock"],
  ["Sốc thị trường", "Market Shock"],
  ["Kịch bản", "Shock"],
  ["Lời / Lỗ (USD)", "Net PnL (USD)"],
  ["Lời / Lỗ ròng (USD)", "Net PnL (USD)"],
  ["Lời / Lỗ (VND)", "Net PnL (VND)"],
  ["PnL ròng (USD)", "Net PnL (USD)"],
  ["PnL ròng (VND)", "Net PnL (VND)"],
  ["PnL Trước ($)", "Before PnL ($)"],
  ["PnL Sau ($)", "After PnL ($)"],
  ["Chênh lệch ($)", "Saved / Diff ($)"],
  ["An toàn ($)", "Safe ($)"],
  ["Cân bằng ($)", "Balanced ($)"],
  ["Tối ưu phí ($)", "Max Fee ($)"],
  ["ROI (%)", "ROI (%)"],
  ["ngày", "d"],
];

const VI_TO_EN = new Map<string, string>(
  EXACT_PHRASE_PAIRS.map(([vi, en]) => [vi, en])
);
const EN_TO_VI = new Map<string, string>(
  EXACT_PHRASE_PAIRS.map(([vi, en]) => [en, vi])
);

function translateText(text: string, locale: "vi" | "en"): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (locale === "en") {
    const exact = VI_TO_EN.get(trimmed);
    if (exact) return exact;
    return trimmed
      .replace(/^Phẫu thuật\s+Ví Demo \$1K$/i, "Demo $1K Wallet Surgery")
      .replace(/^Phẫu thuật\s+(.+)$/i, "Surgery · $1")
      .replace(/^Phẫu thuật Ví\s*·\s*(.+)$/i, "Wallet Surgery · $1")
      .replace(/^Danh mục\s+(\$[\d,.]+):\s*(.+)$/i, "Portfolio $1: $2")
      .replace(/^Danh mục\s+(.+)$/i, "Portfolio · $1")
      .replace(/^Chiến lược\s+([A-Za-z0-9x]+)$/i, "$1 Strategy Model")
      .replace(/^Verdict vào lệnh\s+(.+)$/i, "$1 Trade Verdict")
      .replace(/^Phán quyết nhanh\s+(.+)$/i, "$1 Pre-Trade Verdict")
      .replace(/^Phán quyết\s+([A-Za-z0-9x/]{2,16})$/i, "$1 Verdict")
      .replace(/^Phán quyết 6 tiêu chí từ CoinGecko Pro.*$/i, "6-criteria verdict from CoinGecko Pro, Solana RPC, and live Jupiter slippage.")
      .replace(/^Bảng sốc giá\s+([A-Z0-9x]+)(?:\s*\(USD\s*&\s*VND\))?$/i, "$1 Price Shock Matrix")
      .replace(/^Ma trận sốc giá\s+([A-Za-z0-9x]+)(.*)$/i, "$1 Price Shock Matrix$2")
      .replace(/^PnL ròng theo giá\s+([A-Za-z0-9x]+)$/i, "Net PnL vs $1 Price")
      .replace(/^Tổng PnL:\s*(.+)$/i, "Total PnL: $1")
      .replace(/^Lãi\/Lỗ ròng:\s*(.+)$/i, "Net PnL: $1")
      .replace(/^Net PnL:\s*LP \+ Phí vs Mua Spot\s+([A-Za-z0-9x]+)$/i, "Net PnL: LP + Fees vs Spot $1")
      .replace(/^Đường cong Lời\s*\/\s*Lỗ\s+(.+)$/i, "$1 Net PnL Payoff Curve")
      .replace(/^Biến động giá\s+([A-Za-z0-9x]+)\s*\(%\)$/i, "$1 Price Shock (%)")
      .replace(/^Giá trị\s+([A-Za-z0-9x]+)$/i, "$1 Value")
      .replace(/^Vốn Spot\s+([A-Za-z0-9x/]+)$/i, "$1 Spot Capital")
      .replace(/^Vốn LP\s+([A-Za-z0-9x/]+)$/i, "$1 LP Capital")
      .replace(/^Giá\s+([A-Za-z0-9x]+)$/i, "$1 Price")
      .replace(/^Tỷ trọng Spot\s+([A-Za-z0-9x/]+)\s*\(%\)$/i, "$1 Spot Share (%)")
      .replace(/^Tỷ trọng LP\s+([A-Za-z0-9x/]+)\s*\(%\)$/i, "$1 LP Share (%)")
      .replace(/^Tỷ trọng\s+([A-Za-z0-9x/]+)(?:\s*\(%\))?$/i, "$1 Share (%)")
      .replace(/^Tỷ lệ nạp vốn LP V3\s*\((.+)\)$/i, "V3 LP Capital Split ($1)")
      .replace(/^Phần\s+([A-Za-z0-9x]+)\s+nạp LP$/i, "$1 LP Deposit")
      .replace(/^HODL rổ LP đầu kỳ\s*\((.+)\)$/i, "Initial LP Inventory HODL ($1)")
      .replace(/^Mua Spot\s+([A-Za-z0-9x]+)$/i, "Buy Spot $1")
      .replace(/^Giữ nguyên Spot\s+([A-Za-z0-9x]+)$/i, "Hold Spot $1")
      .replace(/^Chuẩn bị phần\s+([A-Za-z0-9x]+)\s+cho LP$/i, "Prep $1 Leg for V3 LP")
      .replace(/^Nạp LP\s+([A-Za-z0-9x/]+)\s*(?:±khung|±\d+%)?$/i, "Deposit $1 CLMM LP")
      .replace(/^Toán Uniswap V3.*$/i, "Unleveraged two-sided Uniswap V3 / Orca Whirlpool math: IL(0%) = 0 and IL ≤ 0 at all shocks; smooth monotonic APR (<260%) with weights normalized to ≤ 100% capital.")
      .replace(/LP \+ Phí/g, "LP + Fees")
      .replace(/Mua Spot/g, "Buy Spot")
      .replace(/^Backtest 90d\s*·\s*(.+)$/i, "90d Backtest · $1")
      .replace(/^Backtest 90 ngày:\s*Cân bằng vs HODL\s+(.+)$/i, "90d Backtest: Balanced vs $1 HODL")
      .replace(/^Cân bằng \(LP \+ (.+) \+ USDC\)$/i, "Balanced (LP + $1 + USDC)")
      .replace(/^Giữ 100% Spot\s+(.+)$/i, "100% Spot $1 (HODL)")
      .replace(/^Phân bổ vốn Phương án Cân bằng \((.+)\)$/i, "Balanced Capital Split ($1)")
      .replace(/^Vàng RWA \((.+)\)$/i, "RWA Gold ($1)")
      .replace(
        /^Quét (\d+) pool Solana & RWA \(lọc (\d+) pool rủi ro\) · Tự cân tỷ trọng LP \+ Vàng ([A-Za-z0-9]+) \+ USDC theo trần chịu lỗ$/i,
        "Scanned $1 Solana & RWA pools (filtered $2 risky) · Auto-sizes LP + $3 Gold + USDC to fit max loss budget"
      )
      .replace(
        /^Dữ liệu live CoinGecko Pro \((\d+) pool quét, loại (\d+) pool rủi ro, σ=([\d.]+)%\/năm, trượt giá Jupiter ([\d.]+)%\)\. Kéo thanh trượt để tái phân bổ tức thì\.$/i,
        "Live CoinGecko Pro scan ($1 pools, $2 risky filtered, σ=$3%/yr, Jupiter slippage $4%). Drag sliders to rebalance instantly."
      )
      .replace(/^Backtest nến thật 90 ngày\s*\((.+)\)$/i, "Real 90-Day OHLCV Backtest ($1)")
      .replace(/^Chẩn đoán On-Chain & Trượt giá thoát\s*\((.+)\)$/i, "On-Chain & Exit Slippage Audit ($1)")
      .replace(/Đạt (\d+\/\d+) (?:tiêu chí|kiểm tra)/g, "Passed $1 checks")
      .replace(/(\d+) lưu ý cần biết/g, (_, n: string) =>
        `${n} ${Number(n) === 1 ? "warning" : "warnings"} to note`
      )
      .replace(/(\d+) rủi ro nghiêm trọng/g, (_, n: string) =>
        `${n} critical ${Number(n) === 1 ? "risk" : "risks"}`
      )
      .replace(/Trượt giá thật (\d+(?:\.\d+)?%)/g, "Live slippage $1")
      .replace(/Trượt giá (\d+(?:\.\d+)?%)/g, "Slippage $1")
      .replace(/🟢 AN TOÀN/g, "🟢 SAFE")
      .replace(/🟡 CẨN TRỌNG/g, "🟡 CAUTION")
      .replace(/🔴 NGUY HIỂM/g, "🔴 HIGH RISK");
  }

  const exact = EN_TO_VI.get(trimmed);
  if (exact) return exact;
  return trimmed
    .replace(/^Demo \$1K Wallet Surgery$/i, "Phẫu thuật Ví Demo $1K")
    .replace(/^Surgery\s*·\s*Demo \$1K Wallet$/i, "Phẫu thuật Ví Demo $1K")
    .replace(/^Surgery\s*·\s*(.+)$/i, "Phẫu thuật $1")
    .replace(/Demo \$1K Wallet/gi, "Ví Demo $1K")
    .replace(/^Wallet Surgery\s*·\s*(.+)$/i, "Phẫu thuật Ví · $1")
    .replace(/^Portfolio\s+(\$[\d,.]+):\s*(.+)$/i, "Danh mục $1: $2")
    .replace(/^([A-Za-z0-9x]+)\s+Strategy Model$/i, "Chiến lược $1")
    .replace(/^([A-Z0-9x]+)\s+Pre-Trade Verdict$/i, "Phán quyết nhanh $1")
    .replace(/^([A-Z0-9x]+)\s+Trade Verdict$/i, "Phán quyết $1")
    .replace(/^([A-Z0-9x]+)\s+Price Shock Matrix(.*)$/i, "Ma trận sốc giá $1$2")
    .replace(/^Net PnL vs ([A-Za-z0-9x]+) Price$/i, "PnL ròng theo giá $1")
    .replace(/^([A-Za-z0-9x]+)\s+Value$/i, "Giá trị $1")
    .replace(/^([A-Za-z0-9x]+)\s+Price$/i, "Giá $1")
    .replace(/^([A-Za-z0-9x]+)\s+Spot Share \(%\)$/i, "Tỷ trọng Spot $1 (%)")
    .replace(/^([A-Za-z0-9x]+)\s+LP Share \(%\)$/i, "Tỷ trọng LP $1 (%)")
    .replace(/^([A-Z0-9x]+)\s+Net PnL Payoff Curve$/i, "Đường cong Lời / Lỗ $1")
    .replace(/^90d Backtest\s*·\s*(.+)$/i, "Backtest 90d · $1")
    .replace(/^90d Backtest:\s*Balanced vs\s+(.+?)\s+HODL$/i, "Backtest 90 ngày: Cân bằng vs HODL $1")
    .replace(/^Balanced \(LP \+ (.+) \+ USDC\)$/i, "Cân bằng (LP + $1 + USDC)")
    .replace(/^100% Spot\s+(.+?)\s+\(HODL\)$/i, "Giữ 100% Spot $1")
    .replace(/^Balanced Capital Split \((.+)\)$/i, "Phân bổ vốn Phương án Cân bằng ($1)")
    .replace(/^RWA Gold \((.+)\)$/i, "Vàng RWA ($1)")
    .replace(/^([A-Za-z0-9]+) Share \(%\)$/i, "Tỷ trọng $1 (%)")
    .replace(
      /^Scanned (\d+) Solana & RWA pools \(filtered (\d+) risky\) · Auto-sizes LP \+ ([A-Za-z0-9]+) Gold \+ USDC to fit max loss budget$/i,
      "Quét $1 pool Solana & RWA (lọc $2 pool rủi ro) · Tự cân tỷ trọng LP + Vàng $3 + USDC theo trần chịu lỗ"
    )
    .replace(
      /^Live CoinGecko Pro scan \((\d+) pools, (\d+) risky filtered, σ=([\d.]+)%\/yr, Jupiter slippage ([\d.]+)%\)\. Drag sliders to rebalance instantly\.$/i,
      "Dữ liệu live CoinGecko Pro ($1 pool quét, loại $2 pool rủi ro, σ=$3%/năm, trượt giá Jupiter $4%). Kéo thanh trượt để tái phân bổ tức thì."
    )
    .replace(/^Real 90-Day OHLCV Backtest\s*\((.+)\)$/i, "Backtest nến thật 90 ngày ($1)")
    .replace(/^On-Chain & Exit Slippage Audit\s*\((.+)\)$/i, "Chẩn đoán On-Chain & Trượt giá thoát ($1)")
    .replace(/Passed (\d+\/\d+) checks/g, "Đạt $1 kiểm tra")
    .replace(/(\d+) warnings? to note/gi, "$1 lưu ý cần biết")
    .replace(/(\d+) critical risks?/gi, "$1 rủi ro nghiêm trọng")
    .replace(/🟢 SAFE/g, "🟢 AN TOÀN")
    .replace(/🟡 CAUTION/g, "🟡 CẨN TRỌNG")
    .replace(/🔴 HIGH RISK/g, "🔴 NGUY HIỂM");
}

export function localizeGenUiTitle(title: string, locale: "vi" | "en"): string {
  return translateText(title, locale);
}

function localizeWidget(widget: GenUiWidgetSpec, locale: "vi" | "en"): GenUiWidgetSpec {
  switch (widget.type) {
    case "kpi-grid":
      return {
        ...widget,
        ...(widget.title ? { title: translateText(widget.title, locale) } : {}),
        items: widget.items.map((item) => ({
          ...item,
          label: translateText(item.label, locale),
          ...(item.subtitle ? { subtitle: translateText(item.subtitle, locale) } : {}),
        })),
      };
    case "alert":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        message: translateText(widget.message, locale),
      };
    case "gauge":
      return {
        ...widget,
        label: translateText(widget.label, locale),
        ...(widget.caption ? { caption: translateText(widget.caption, locale) } : {}),
      };
    case "scenario-table":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        ...(widget.rowLabel ? { rowLabel: translateText(widget.rowLabel, locale) } : {}),
        columns: widget.columns.map((c) => ({
          ...c,
          label: translateText(c.label, locale),
        })),
      };
    case "chart":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        ...(widget.xLabel ? { xLabel: translateText(widget.xLabel, locale) } : {}),
        ...(widget.referenceXLabel
          ? { referenceXLabel: translateText(widget.referenceXLabel, locale) }
          : {}),
        series: widget.series.map((s) => ({
          ...s,
          label: translateText(s.label, locale),
        })),
      };
    case "breakdown":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        items: widget.items.map((i) => ({
          ...i,
          label: translateText(i.label, locale),
        })),
      };
    case "historical-backtest":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        ...(widget.source ? { source: translateText(widget.source, locale) } : {}),
        ...(widget.strategyLabel
          ? { strategyLabel: translateText(widget.strategyLabel, locale) }
          : {}),
        ...(widget.benchmarkLabel
          ? { benchmarkLabel: translateText(widget.benchmarkLabel, locale) }
          : {}),
      };
    case "strategy-cards":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        options: widget.options.map((o) => ({
          ...o,
          name: translateText(o.name, locale),
          tagline: translateText(o.tagline, locale),
        })),
      };
    case "holdings-audit":
      return {
        ...widget,
        title: translateText(widget.title, locale),
        ...(widget.walletLabel
          ? { walletLabel: translateText(widget.walletLabel, locale) }
          : {}),
      };
  }
}

export function localizeGenUiSpecForLocale(
  spec: GenUiAppSpec,
  locale: "vi" | "en",
): GenUiAppSpec {
  return {
    ...spec,
    badge: translateText(spec.badge, locale),
    subtitle: translateText(spec.subtitle, locale),
    ...(spec.notes ? { notes: translateText(spec.notes, locale) } : {}),
    inputs: spec.inputs.map((inp) => ({
      ...inp,
      label: translateText(inp.label, locale),
      ...(inp.unit ? { unit: translateText(inp.unit, locale) } : {}),
    })),
    widgets: spec.widgets.map((w) => localizeWidget(w, locale)),
    ...(spec.executionSteps
      ? {
          executionSteps: spec.executionSteps.map((step) => ({
            ...step,
            title: translateText(step.title, locale),
            ...(step.subtitle
              ? { subtitle: translateText(step.subtitle, locale) }
              : {}),
          })),
        }
      : {}),
  };
}
