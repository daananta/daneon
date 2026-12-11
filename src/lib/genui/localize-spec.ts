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
  ["Tái cân bằng Ví Demo $1K", "Rebalance · Demo $1K"],
  ["Tái cân bằng Ví", "Wallet Rebalance"],
  ["Tái cân bằng toly.sol", "Rebalance · toly.sol"],
  ["Ví Demo $1K", "Demo $1K"],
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
  ["Cắt lỗ", "Stop"],
  ["Mức chốt lời (%)", "Take Profit (%)"],
  ["Chốt lời (%)", "Take Profit (%)"],
  ["Chốt lời", "Target"],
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
  ["Tỷ lệ PAXG trong khiên (%)", "PAXG % of Shield"],
  ["Kịch bản sốc giá", "Market Shock"],
  ["Biến động giá (%)", "Price Shock (%)"],
  ["Kịch bản giá (%)", "Price Shock (%)"],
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
  ["Tổng quan chiến lược", "Strategy Summary"],
  ["Tổng quan LP", "LP Summary"],
  ["Chiến lược", "Strategy"],
  ["Phân bổ vốn", "Capital Split"],
  ["Phân bổ vốn các nhánh", "Multi-Branch Capital Split"],
  ["Tổng tỷ trọng vượt 100%", "Total Weight Exceeds 100%"],
  [
    "Giảm tỷ trọng nhánh Stake hoặc PAXG để tổng vốn phân bổ không vượt 100%.",
    "Lower Stake or PAXG weight so total portfolio allocation stays within 100%.",
  ],
  ["Vốn ban đầu ($)", "Initial Capital ($)"],
  ["Cơ cấu vốn", "Capital Structure"],
  ["Vốn vay nằm ngoài pool LP", "Idle Borrowed Capital"],
  ["Mua PAXG", "Buy PAXG"],
  ["Mua PAXG qua Jupiter", "Buy PAXG via Jupiter"],
  ["Đổi USDC → PAXG qua Jupiter", "Swap USDC → PAXG via Jupiter"],
  ["Giữ USDC dự phòng", "Hold USDC Reserve"],
  ["Giữ phần vốn dự phòng bằng USDC", "Keep reserve capital in USDC"],
  ["So với 100% Spot", "vs 100% Spot"],
  ["So với Spot", "vs Spot"],
  ["0.0% (Hiện tại)", "0.0% (Spot)"],
  ["0% (Hiện tại)", "0% (Spot)"],
  ["Lãi suất gửi Kamino (%)", "Kamino Supply APR (%)"],
  ["Lãi Kamino", "Kamino Yield"],
  ["USDC gửi Kamino", "Kamino USDC Supply"],
  ["Gửi USDC vào Kamino", "Supply USDC on Kamino"],
  [
    "Gửi USDC kiếm lãi trên Kamino Lend (không vay, không thanh lý)",
    "Supply USDC to earn yield on Kamino Lend (no debt, no liquidation)",
  ],
  [
    "Tổng tỷ trọng các nhánh đang vượt 100%; hệ thống tự giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn.",
    "Combined branch weights exceed 100%; allocations are automatically capped to remaining capital so total principal stays conserved at 100%.",
  ],
  ["PnL Danh mục", "Portfolio PnL"],
  ["Lãi kỳ vọng 0% (LP)", "Expected 0% Yield (LP)"],
  ["HODL đầu kỳ", "Initial HODL"],
  ["LP + Phí", "LP + Fees"],
  ["Dữ liệu dự phòng", "Fallback Series"],
  ["Ngoài khung giá — tạm dừng phí LP", "Out of range — LP fees paused"],
  [
    "Giá ra ngoài biên độ tập trung: vị thế chuyển về một tài sản và giảm tích phí.",
    "Price left your range: position shifted 100% into one asset and fee accrual slowed.",
  ],
  [
    "Giá ra ngoài biên độ tập trung: vị thế chuyển 100% sang một tài sản và tạm dừng tích phí LP (0%).",
    "Price left your range: position shifted 100% into one asset and LP fee accrual paused (0%).",
  ],
  ["Stress-test danh mục", "Portfolio Stress Test"],
  ["LP + Phòng vệ vs Giữ Spot", "Hedged + LP vs Spot"],
  ["Phân bổ danh mục", "Portfolio Split"],
  ["Mint/Freeze · Top-10 · Thanh khoản", "Mint/Freeze · Top-10 · Liquidity"],
  ["Đồng bộ theo thông số", "Synced to parameters"],
  ["Đổi qua Jupiter", "Execute swap via Jupiter"],
  ["Giải ngân phần vốn theo bậc DCA", "Deploy filled DCA tranche"],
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
  ["Lỗ sập -30% (chưa phí)", "Crash -30% (ex-fees)"],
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
    "Khung rộng ±35%, giữ lỗ sập -30% dưới 60% ngân sách",
    "Wide ±35% band, caps -30% crash loss under 60% of budget",
  ],
  [
    "Tối ưu dòng tiền LP ±22% ngay sát trần lỗ cho phép",
    "Maximizes ±22% LP cashflow right inside your loss cap",
  ],
  [
    "Cân bằng dòng tiền LP ±22% trong ~88% trần chịu lỗ",
    "Balances ±22% LP cashflow within ~88% of your loss cap",
  ],
  [
    "Tập trung khung ±12% lấy phí cao nhất, rủi ro vượt trần lỗ",
    "Concentrated ±12% band for max fees, higher crash drawdown",
  ],
  [
    "Tập trung khung ±12% tối đa phí ngay sát trần lỗ",
    "Concentrated ±12% band for max fees right at your loss cap",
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
  ["Kịch bản giá", "Price Shock"],
  ["Sốc giá", "Shock"],
  ["Sốc thị trường", "Market Shock"],
  ["Kịch bản", "Shock"],
  ["Lời / Lỗ (USD)", "Net PnL (USD)"],
  ["Lời / Lỗ ròng (USD)", "Net PnL (USD)"],
  ["Lời / Lỗ (VND)", "Net PnL (VND)"],
  ["Lãi/Lỗ ròng (USD)", "Net PnL (USD)"],
  ["Lãi/Lỗ ròng (VND)", "Net PnL (VND)"],
  ["LP ròng (USD)", "LP Net (USD)"],
  ["LP ròng (VND)", "LP Net (VND)"],
  ["Phí LP (VND)", "LP Fees (VND)"],
  ["PnL Danh mục (VND)", "Portfolio PnL (VND)"],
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

  // Leveraged Borrow / Kamino / Jito / Composable DeFi Chain labels
  ["CLMM LP Đòn bẩy & Kamino", "Leveraged CLMM LP & Kamino"],
  ["LP Đòn Bẩy & Vay Kamino", "Leveraged CLMM LP & Kamino"],
  ["Chuỗi DeFi Solana đa giao thức", "Composable Solana DeFi Chain"],
  ["Tóm tắt chuỗi chiến lược liên kết", "Composable Chain Summary"],
  ["Lợi nhuận ròng kỳ hạn", "Horizon Net PnL"],
  ["ROE ròng quy năm", "Net ROE (%/yr)"],
  ["Trên vốn tự có · sau phí", "On equity · net of fees"],
  ["Thời gian trong khung (%)", "Time in Range (%)"],
  ["Vốn vay nằm ngoài pool LP", "Borrowed Capital Idle Outside LP"],
  [
    "Tổng tỷ trọng vượt 100% — tự động chuẩn hóa",
    "Total Weights Exceed 100% — Auto-Normalized",
  ],
  [
    "Tổng tỷ trọng Spot + LP đang vượt 100%; nhánh LP tự động giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn.",
    "Combined Spot + LP weights exceed 100%; the LP leg is automatically capped to remaining capital so total principal stays conserved at 100%.",
  ],
  [
    "Khung giá thanh khoản tập trung đồng bộ trực tiếp theo thanh trượt",
    "Concentrated liquidity bounds synced live with your sliders",
  ],
  [
    "Phòng thủ biến động bằng RWA Vàng token hóa trên Solana",
    "Tokenized Gold RWA hedge on Solana",
  ],
  [
    "Phần vốn không phân bổ giữ bằng USDC dự phòng",
    "Unallocated reserve kept in USDC",
  ],
  ["Lãi ròng Carry (Lãi − Phí vay)", "Net Carry (Yield − Borrow)"],
  ["Lãi ròng Carry", "Net Carry"],
  ["Gồm biến động giá & IL", "Includes price move & IL"],
  ["Staking + Phí LP − Lãi vay (0% sốc)", "Staking + LP fees − borrow (0% shock)"],
  ["Phí LP − Lãi vay (0% sốc)", "LP fees − borrow (0% shock)"],
  ["Staking + Phí LP (0% sốc)", "Staking + LP fees (0% shock)"],
  ["Khiên Vàng PAXG (%)", "PAXG Gold Shield (%)"],
  ["Khiên Vàng PAXG", "PAXG Gold Shield"],
  ["Mua Khiên Vàng PAXG qua Jupiter", "Buy PAXG Gold Shield via Jupiter"],
  ["Kỳ hạn mô phỏng (ngày)", "Simulation Horizon (days)"],
  ["Chuỗi liên kết (PnL ròng)", "Composable Chain (Net PnL)"],
  ["Vốn tự có ($)", "Own Equity"],
  ["Vốn tự có", "Own Equity"],
  ["Vốn chủ sở hữu", "Own Equity"],
  ["Vốn chủ sở hữu ($)", "Own Equity ($)"],
  ["Đòn bẩy", "Leverage"],
  ["Khung CLMM ±%", "CLMM Range ±%"],
  ["Lãi suất vay APR", "Borrow APR"],
  ["Lãi vay (APR)", "Borrow APR"],
  ["Lãi vay Kamino (APR)", "Kamino Borrow APR"],
  ["Lãi Staking Jito (APY)", "Jito Staking APY"],
  ["Lãi Staking (APY)", "Staking APY"],
  ["LTV vay Kamino (%)", "Kamino Borrow LTV (%)"],
  ["Tỷ lệ LTV (%)", "LTV Ratio (%)"],
  ["Ngưỡng thanh lý (%)", "Liquidation Threshold (%)"],
  ["Tỷ lệ đổi sang SOL (%)", "Swap-to-SOL Share (%)"],
  ["Số lượng SOL", "SOL Quantity"],
  ["Dự phóng Dòng tiền, Health Factor & Vốn ròng", "Projected Carry, Health Factor & Equity"],
  ["Hệ số sức khỏe", "Health Factor"],
  ["Hệ số sức khỏe (HF)", "Health Factor (HF)"],
  ["Giá thanh lý", "Liq. Price"],
  ["Giá thanh lý (USD)", "Liquidation Price"],
  ["Đệm giảm giá an toàn", "Liquidation Buffer"],
  ["Dòng tiền / tháng", "Monthly Carry"],
  ["Dòng tiền tháng", "Monthly Carry"],
  ["Vốn ròng", "Net Equity"],
  ["Lợi nhuận ròng 30 ngày", "30d Net PnL"],
  ["Lãi Staking Jito", "Jito Staking Yield"],
  ["Chi phí lãi vay Kamino", "Kamino Borrow Interest"],
  ["Lãi vay Kamino", "Kamino Borrow Cost"],
  ["Tài sản thế chấp tách biệt", "Isolated Collateral"],
  ["Tài sản thế chấp jitoSOL", "jitoSOL Collateral"],
  ["Nợ vay USDC", "Borrowed USDC"],
  ["Cảnh báo thanh lý (HF < 1.0)", "Liquidation Alert (HF < 1.0)"],
  [
    "Hệ số sức khỏe tài sản thế chấp xuống dưới 1.0 (LTV ≥ 82%) ở kịch bản sốc này — vị thế sẽ bị thanh lý.",
    "Collateral Health Factor dropped below 1.0 (LTV >= 82%) under this shock — position gets liquidated.",
  ],
  [
    "Health Factor tài sản thế chấp đã giảm dưới 1.0 (LTV >= 80%) ở kịch bản này — vị thế sẽ bị thanh lý.",
    "Collateral Health Factor dropped below 1.0 (LTV >= 80%) under this shock — position gets liquidated.",
  ],
  [
    "Hệ số sức khỏe tài sản thế chấp xuống dưới 1.0 ở kịch bản sốc này — vị thế Kamino có nguy cơ bị thanh lý.",
    "Collateral Health Factor dropped below 1.0 under this shock — Kamino position faces liquidation.",
  ],
  ["Chênh lệch phí âm", "Negative Fee Carry"],
  ["Dòng tiền phí âm", "Negative Fee Carry"],
  [
    "Chi phí lãi vay tích lũy vượt quá doanh thu phí LP.",
    "Accrued borrow interest exceeds LP fee revenue.",
  ],
  [
    "Lãi vay tích lũy đang vượt doanh thu phí LP.",
    "Accrued borrow interest exceeds LP fee revenue.",
  ],
  ["Tỷ lệ LTV thế chấp (Ngưỡng thanh lý 82%)", "Collateral LTV Ratio (82% Liq. Threshold)"],
  ["Tỷ lệ vay LTV thế chấp (Ngưỡng thanh lý 80%)", "Collateral LTV Ratio (80% Liq. Threshold)"],
  ["Tỷ lệ LTV thế chấp (Ngưỡng thanh lý 80%)", "Collateral LTV Ratio (80% Liq. Threshold)"],
  ["Tỷ lệ LTV thế chấp", "Collateral LTV Ratio"],
  [
    "Tính chặt trên tài sản thế chấp CLMM hiện hành (không cộng phí chưa thu)",
    "Computed strictly against live CLMM collateral (excluding uncollected fees)",
  ],
  [
    "Tính chặt theo giá trị tài sản thế chấp CLMM hiện tại (không cộng trước phí chưa thu)",
    "Computed strictly against live CLMM collateral (excluding uncollected fees)",
  ],
  [
    "Tính chặt theo tài sản thế chấp tách biệt jitoSOL (không gộp vị thế LP)",
    "Computed strictly against isolated jitoSOL collateral (excluding LP position)",
  ],
  ["PnL ròng & Dòng tiền phí theo cú sốc giá", "Net PnL & Carry vs Price Shock"],
  ["PnL ròng & Dòng tiền theo Sốc giá", "Net PnL & Carry vs Price Shock"],
  ["Chênh lệch phí", "Fee Carry"],
  ["Phí ròng (Carry)", "Fee Carry"],
  ["Đường cong PnL chuỗi 4 bước vs Giữ SOL", "4-Step Chain Payoff vs Hold SOL"],
  ["Giữ 100% SOL", "Hold 100% SOL"],
  ["Ma trận sốc giá & Thanh lý", "Price Shock & Liquidation Matrix"],
  ["Bảng sốc giá SOL (-30% → +40%)", "SOL Price Shock Matrix (-30% to +40%)"],
  ["Giá", "Price"],
  ["LTV", "LTV"],
  ["IL LP (%)", "LP IL (%)"],
  ["So với giữ SOL", "vs Hold SOL"],
  ["Cấu trúc vốn vị thế (100%)", "Position Capital Structure (100%)"],
  ["Cơ cấu vốn vị thế (100%)", "Position Capital Structure (100%)"],
  ["Cơ cấu vốn vị thế", "Position Capital Structure"],
  ["Nợ vay Kamino", "Borrowed Debt"],
  ["Nợ vay", "Borrowed Debt"],
  ["Phân bổ USDC vay (100%)", "Borrowed USDC Deployment (100%)"],
  ["Phân bổ USDC vay", "Borrowed USDC Deployment"],
  ["Động lực Lãi/Chi phí 30 ngày", "30d Yield & Cost Drivers"],
  ["Phần SOL nạp LP Orca", "Orca LP SOL Leg"],
  ["Phần USDC nạp LP Orca", "Orca LP USDC Leg"],
  [
    "Sử dụng công thức định giá tài sản thế chấp Uniswap V3 / Orca CLMM theo từng đoạn trên [Pa, Pb] với 0% phí ngoài khung, ngưỡng thanh lý 82% và lãi vay tích lũy.",
    "Uses exact piecewise Uniswap V3 / Orca CLMM collateral valuation over [Pa, Pb] with 0% fees outside range, 82% liquidation threshold, and accrued borrow interest.",
  ],
  [
    "Mô hình định giá CLMM Uniswap V3 / Orca từng đoạn trên [Pa, Pb] với 0% phí ngoài vùng, ngưỡng thanh lý 80% và lãi vay tích lũy.",
    "Uses exact piecewise Uniswap V3 / Orca CLMM collateral valuation over [Pa, Pb] with 0% fees outside range, 80% liquidation threshold, and accrued borrow interest.",
  ],

  // DCA Dip Ladder fallback labels
  ["Bậc thang DCA bắt đáy", "DCA Dip Ladder"],
  ["Tổng ngân sách", "Total Budget"],
  ["Số bậc DCA", "Ladder Rungs"],
  ["Mức giảm sâu nhất", "Deepest Dip"],
  ["Độ nghiêng bắt đáy", "Dip Weight Tilt"],
  ["Mục tiêu chốt lời vs Spot", "Exit vs Spot"],
  ["Tỷ lệ khớp bậc", "Ladder Filled"],
  ["Tóm tắt thực thi bậc thang DCA", "Ladder Execution Summary"],
  ["Giá vào trung bình", "Avg Entry"],
  ["PnL dự phóng", "Projected PnL"],
  ["ROI ròng", "Net ROI"],
  ["Chiết khấu so với Spot", "Spot Discount"],
  ["Số token mua được", "Tokens Bought"],
  ["PnL (VND)", "PnL (VND)"],
  ["Dưới điểm hòa vốn", "Below Breakeven"],
  [
    "Mục tiêu chốt lời đang thấp hơn giá vốn DCA bình quân.",
    "Exit target sits below weighted DCA average entry.",
  ],
  ["Mức chiết khấu dưới giá Spot", "Discount Below Spot"],
  [
    "Độ nghiêng càng lớn giúp giá vốn trung bình càng thấp dưới giá Spot",
    "Larger dip tilt pushes average entry deeper below live spot price",
  ],
  ["So sánh DCA Bậc thang vs Mua 1 lần", "DCA Ladder vs Lump-Sum Payoff"],
  ["Hòa vốn", "Breakeven"],
  ["PnL DCA Bậc thang", "DCA Ladder PnL"],
  ["PnL Mua 1 lần", "Lump-Sum PnL"],
  ["Ma trận mục tiêu chốt lời", "Exit Target Matrix"],
  ["Mức tăng/giảm", "Exit Move"],
  ["Giá chốt", "Exit Price"],
  ["Tổng giá trị", "Total Value"],
  ["ROI", "ROI"],
  ["Phân bổ ngân sách (100%)", "Budget Allocation (100%)"],
  ["Vốn đã giải ngân", "Deployed Capital"],
  ["Tiền mặt dự phòng (USDC)", "Dry Powder (USDC)"],
  [
    "Tăng tỷ trọng ở các bậc giá sâu hơn khi độ nghiêng tăng; phần chưa giải ngân giữ bằng USDC.",
    "Weights deeper rungs more heavily as Dip Weight Tilt increases; dry powder remains in USDC.",
  ],

  // Dynamically added table columns & common quant labels (bidirectional VI <-> EN)
  ["VND", "VND"],
  ["Quy đổi VND", "VND Equivalent"],
  ["Giá trị VND", "VND Value"],
  ["Giá trị (VND)", "Value (VND)"],
  ["Giá trị (USD)", "Value (USD)"],
  ["Giá trị ($)", "Value ($)"],
  ["Giá trị", "Value"],
  ["Tổng (VND)", "Total (VND)"],
  ["Tổng (USD)", "Total (USD)"],
  ["Tổng ($)", "Total ($)"],
  ["Tổng giá trị (VND)", "Total Value (VND)"],
  ["Tổng giá trị (USD)", "Total Value (USD)"],
  ["Tổng giá trị ($)", "Total Value ($)"],
  ["Tổng", "Total"],
  ["ROI quy năm (%)", "Annualized ROI (%)"],
  ["ROI quy năm", "Annualized ROI"],
  ["Lợi suất (%)", "Yield (%)"],
  ["Lợi suất ròng (%)", "Net Yield (%)"],
  ["Lợi suất", "Yield"],
  ["Lợi nhuận (%)", "Profit (%)"],
  ["Lợi nhuận ròng (%)", "Net Profit (%)"],
  ["Lợi nhuận (VND)", "Profit (VND)"],
  ["Lợi nhuận (USD)", "Profit (USD)"],
  ["Lợi nhuận ($)", "Profit ($)"],
  ["Lợi nhuận", "Profit"],
  ["Kịch bản (%)", "Shock (%)"],
  ["Tài sản thế chấp", "Collateral"],
  ["Tài sản thế chấp ($)", "Collateral ($)"],
  ["Tài sản thế chấp (USD)", "Collateral (USD)"],
  ["Tài sản thế chấp (VND)", "Collateral (VND)"],
  ["Dư nợ", "Debt"],
  ["Dư nợ ($)", "Debt ($)"],
  ["Dư nợ (USD)", "Debt (USD)"],
  ["Dư nợ (VND)", "Debt (VND)"],
  ["Tổng dư nợ", "Total Debt"],
  ["Tổng dư nợ ($)", "Total Debt ($)"],
  ["Tổng dư nợ (USD)", "Total Debt (USD)"],
  ["Tổng dư nợ (VND)", "Total Debt (VND)"],
  ["Cột mới", "New Column"],
  ["Giá hòa vốn", "Breakeven Price"],
  ["Tổn thất tạm thời", "Impermanent Loss"],
  ["Tổn thất tạm thời (%)", "Impermanent Loss (%)"],
  ["Đệm thanh lý", "Liquidation Buffer"],
  ["Đệm thanh lý (%)", "Liquidation Buffer (%)"],
  ["Giá trị danh mục (VND)", "Portfolio Value (VND)"],
  ["Giá trị danh mục (USD)", "Portfolio Value (USD)"],
  ["Giá trị danh mục ($)", "Portfolio Value ($)"],
  ["Vốn ròng (VND)", "Net Equity (VND)"],
  ["Vốn ròng (USD)", "Net Equity (USD)"],
  ["Vốn ròng ($)", "Net Equity ($)"],
];

const VI_TO_EN_ALIASES: ReadonlyArray<[string, string]> = [
  ["Lãi/Lỗ (VND)", "PnL (VND)"],
  ["Lãi / Lỗ (VND)", "PnL (VND)"],
  ["Lãi/Lỗ VND", "PnL (VND)"],
  ["Lãi/Lỗ (USD)", "PnL (USD)"],
  ["Lãi / Lỗ (USD)", "PnL (USD)"],
  ["Lãi/Lỗ USD", "PnL (USD)"],
  ["Lãi/Lỗ ($)", "PnL ($)"],
  ["Lãi/Lỗ", "PnL"],
  ["Lãi / Lỗ", "PnL"],
  ["Lời / Lỗ", "PnL"],
  ["Quy đổi (VND)", "VND Equivalent"],
  ["Giá trị quy đổi (VND)", "Value (VND)"],
  ["Đổi sang VND", "VND Equivalent"],
  ["Thế chấp", "Collateral"],
  ["Thế chấp ($)", "Collateral ($)"],
  ["Thế chấp (USD)", "Collateral (USD)"],
  ["Thế chấp (VND)", "Collateral (VND)"],
  ["Dư nợ vay", "Debt"],
  ["Tỷ suất lợi nhuận (%)", "Return (%)"],
  ["Tỷ suất sinh lời (%)", "Return (%)"],
];

const EN_TO_VI_ALIASES: ReadonlyArray<[string, string]> = [
  ["Scenario", "Kịch bản"],
  ["Scenario (%)", "Kịch bản (%)"],
  ["Return (%)", "Lợi suất (%)"],
  ["Net Return (%)", "Lợi suất ròng (%)"],
  ["Return", "Lợi suất"],
  ["Profit/Loss (VND)", "Lãi/Lỗ (VND)"],
  ["Profit / Loss (VND)", "Lãi/Lỗ (VND)"],
  ["Profit/Loss (USD)", "Lãi/Lỗ (USD)"],
  ["Profit / Loss (USD)", "Lãi/Lỗ (USD)"],
  ["Profit/Loss ($)", "Lãi/Lỗ ($)"],
  ["Profit/Loss", "Lãi/Lỗ"],
  ["Profit / Loss", "Lãi/Lỗ"],
  ["Converted (VND)", "Quy đổi VND"],
  ["Converted Value (VND)", "Giá trị (VND)"],
];

const VI_TO_EN = new Map<string, string>([
  ...EXACT_PHRASE_PAIRS.map(([vi, en]): [string, string] => [vi, en]),
  ...VI_TO_EN_ALIASES,
]);
const EN_TO_VI = new Map<string, string>([
  ...EXACT_PHRASE_PAIRS.map(([vi, en]): [string, string] => [en, vi]),
  ...EN_TO_VI_ALIASES,
]);

const VI_TO_EN_LOWER = new Map<string, string>();
for (const [vi, en] of VI_TO_EN) {
  if (vi.length >= 2) {
    const key = vi.toLowerCase();
    if (!VI_TO_EN_LOWER.has(key)) VI_TO_EN_LOWER.set(key, en);
  }
}

const EN_TO_VI_LOWER = new Map<string, string>();
for (const [en, vi] of EN_TO_VI) {
  if (en.length >= 2) {
    const key = en.toLowerCase();
    if (!EN_TO_VI_LOWER.has(key)) EN_TO_VI_LOWER.set(key, vi);
  }
}

function translateText(text: string, locale: "vi" | "en"): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (locale === "en") {
    const exact = VI_TO_EN.get(trimmed) ?? VI_TO_EN_LOWER.get(trimmed.toLowerCase());
    if (exact) return exact;
    return trimmed
      .replace(/^(?:Phẫu thuật|Tái cân bằng)\s+Ví Demo \$1K$/i, "Rebalance · Demo $1K")
      .replace(/^(?:Phẫu thuật|Tái cân bằng) Ví\s*·\s*(.+)$/i, "Wallet Rebalance · $1")
      .replace(/^(?:Phẫu thuật|Tái cân bằng)\s+(.+)$/i, "Rebalance · $1")
      // Composable DeFi Chain dynamic templates (VI -> EN)
      .replace(
        /^Chuỗi\s+(\d+)\s+bước\s*\+\s*Khiên\s+vàng\s+PAXG\s+(\d+(?:\.\d+)?)%(.*)$/i,
        "$1-Step Chain + $2% PAXG Gold Shield$3"
      )
      .replace(/^Chuỗi\s+(\d+)\s+bước\s*·\s*(.+)$/i, "$1-Step Chain · $2")
      .replace(/^Chuỗi\s+(\d+)\s+bước$/i, "$1-Step Chain")
      .replace(/^Chuỗi\s+(.+?)\.\.\.$/i, "$1 Chain...")
      .replace(/^Chuỗi\s+(.+)$/i, "$1 Chain")
      .replace(
        /^(.+?)\s*·\s*([A-Za-z0-9x]+)\s*\(([A-Za-z0-9x]+)\s+thế chấp tách biệt\)$/i,
        "$1 · $2 (isolated $3 collateral)"
      )
      .replace(
        /^Mô hình liên kết\s+(.+?)\s+cho\s+([A-Za-z0-9x]+):\s*tài sản thế chấp tách biệt,\s*thanh lý\s+([A-Za-z0-9]+)\s*&\s*phí CLMM V3 đồng bộ quy trình thực thi(?:\.\.\.)?$/i,
        "Composable $1 model for $2: isolated collateral, $3 liquidation & V3 CLMM LP synced to execution pipeline"
      )
      .replace(
        /^Tài sản thế chấp\s+([A-Za-z0-9x]+)\s+trên\s+([A-Za-z0-9]+)\s+được tách biệt hoàn toàn khỏi LP\s+([A-Za-z0-9]+);\s*phí LP về 0 khi giá ra ngoài khung và IL luôn <= 0 so với HODL\.?$/i,
        "$1 collateral on $2 is strictly isolated from $3 LP; LP fee accrual drops to 0 out of range and V3 IL is always <= 0 vs HODL."
      )
      .replace(/^Số lượng\s+([A-Za-z0-9x]+)\s+ban đầu$/i, "Initial $1 Principal")
      .replace(/^Tỷ trọng Stake\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 Staked Collateral (%)")
      .replace(
        /^Phân bổ\s+([A-Za-z0-9x]+)\s+gốc\s*\(Stake & LP trực tiếp\)$/i,
        "$1 Principal Split (Staked vs Direct LP)"
      )
      .replace(/^Stake\s+([A-Za-z0-9]+)\s*→\s*([A-Za-z0-9]+)$/i, "$1 Stake → $2")
      .replace(/^([A-Za-z0-9x]+)\s+trực tiếp vào LP\s+([A-Za-z0-9]+)$/i, "Direct $1 to $2 LP")
      .replace(/^Lãi suất Stake\s+([A-Za-z0-9]+)\s*\(%\/năm\)$/i, "$1 Staking APY (%)")
      .replace(/^Tỷ lệ vay LTV\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 Borrow LTV (%)")
      .replace(/^Lãi vay\s+([A-Za-z0-9x]+)\s+([A-Za-z0-9]+)\s*\(%\/năm\)$/i, "$2 $1 Borrow APR (%)")
      .replace(/^Ngưỡng thanh lý\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 Liq. Threshold (%)")
      .replace(/^Lệch neo\s+([A-Za-z0-9x]+)\s*\(%\)$/i, "$1 Depeg Stress (%)")
      .replace(
        /^Tỷ lệ đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s*\(([A-Za-z0-9]+)\)$/i,
        "$1 → $2 Swap Split ($3)"
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s*\(([A-Za-z0-9]+)\)$/i,
        "$1 → $2 Swap ($3)"
      )
      .replace(/^Biên dưới LP\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 LP Lower Bound (%)")
      .replace(/^Biên trên LP\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 LP Upper Bound (%)")
      .replace(/^Khung giá LP\s+([A-Za-z0-9]+)\s*\(±%\)$/i, "$1 CLMM LP Range (±%)")
      .replace(/^APR nền pool\s+([A-Za-z0-9]+)\s*\(%\)$/i, "$1 Pool Reference APR (%)")
      .replace(/^Giá thanh lý\s+([A-Za-z0-9]+)$/i, "$1 Liquidation Price")
      .replace(/^Tài sản thế chấp tách biệt\s*\(([A-Za-z0-9x]+)\)$/i, "Isolated $1 collateral")
      .replace(/^Giá trị vị thế\s*\(([A-Za-z0-9x]+)\)$/i, "Position Value ($1)")
      .replace(/^Health Factor\s*\(([A-Za-z0-9]+)\)$/i, "$1 Health Factor")
      .replace(/^Rủi ro thanh lý\s+([A-Za-z0-9]+)$/i, "$1 Liquidation Risk")
      .replace(
        /^Health Factor dưới ([\d.]+) ở kịch bản này — giảm LTV hoặc thêm\s+([A-Za-z0-9x]+)\s+thế chấp\.$/i,
        "Health Factor below $1 here — lower LTV or add $2 collateral."
      )
      .replace(
        /^Hơn 20%\s+([A-Za-z0-9x]+)\s+vay chưa vào pool LP — chỉnh tỷ lệ đổi Jupiter để tối ưu\.$/i,
        "Over 20% of borrowed $1 sits outside LP — adjust Jupiter swap split."
      )
      .replace(/^LTV\s+([A-Za-z0-9]+)$/i, "$1 LTV")
      .replace(/^PnL so với giữ\s+([A-Za-z0-9x]+)$/i, "PnL vs Hold $1")
      .replace(/^PnL so với 100% Spot\s+([A-Za-z0-9x]+)$/i, "PnL vs 100% Spot $1")
      .replace(/^PnL theo giá\s+([A-Za-z0-9x]+)$/i, "$1 PnL Curve")
      .replace(/^Giữ\s+([A-Za-z0-9x]+)$/i, "Hold $1")
      .replace(/^So với giữ\s+([A-Za-z0-9x]+)$/i, "vs Hold $1")
      .replace(/^Sốc giá\s+([A-Za-z0-9x]+)$/i, "$1 Price Shocks")
      .replace(/^Backtest 90 ngày\s*\((.+)\)$/i, "90d Backtest ($1)")
      .replace(/^Đánh giá\s+([A-Za-z0-9x/]+)$/i, "$1 Check")
      .replace(/^Kiểm tra\s+([A-Za-z0-9x/]+)$/i, "Verify $1")
      .replace(
        /^Kiểm tra on-chain, trượt giá & cắt lỗ\s+([A-Za-z0-9x]+)$/i,
        "On-chain check, live slippage & stop-loss for $1"
      )
      .replace(/^An toàn\s*·\s*(\d+\/\d+)\s+đạt$/i, "Safe · $1 passed")
      .replace(/^Lưu ý\s*·\s*(\d+)\s+cảnh báo$/i, (_, n: string) =>
        `Note · ${n} ${Number(n) === 1 ? "warning" : "warnings"}`
      )
      .replace(/^Rủi ro cao\s*·\s*(\d+)\s+cảnh báo$/i, (_, n: string) =>
        `High risk · ${n} ${Number(n) === 1 ? "issue" : "issues"}`
      )
      .replace(/^Phân bổ\s+([A-Za-z0-9x]+)\s+vay$/i, "Borrowed $1 Split")
      .replace(/^Thế chấp ròng\s*\(([A-Za-z0-9]+)\)$/i, "Net Collateral ($1)")
      .replace(/^([A-Za-z0-9x]+)\s+vay\s*\(([A-Za-z0-9]+)\s+LP\)$/i, "Borrowed $1 ($2 LP)")
      .replace(/^Thế chấp\s*&\s*Nợ\s+([A-Za-z0-9]+)$/i, "$1 Collateral & Debt")
      .replace(/^Vốn ròng\s+([A-Za-z0-9]+)$/i, "$1 Net Equity")
      .replace(/^Nợ\s+([A-Za-z0-9x]+)$/i, "$1 Debt")
      .replace(
        /^Stake\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+trên\s+([A-Za-z0-9]+)$/i,
        "Stake $1 → $2 on $3"
      )
      .replace(
        /^Thế chấp\s+([A-Za-z0-9x]+)\s*·\s*Vay\s+([A-Za-z0-9x]+)$/i,
        "Supply $1 · Borrow $2"
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)$/i,
        "Swap $1 → $2 via $3"
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s*\(LP\)$/i,
        "Swap $1 → $2 (LP)"
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i,
        "Swap $1 → $2"
      )
      .replace(
        /^Nạp cặp\s+([A-Za-z0-9x/]+)\s+trên\s+([A-Za-z0-9\s]+)$/i,
        "Add $1 LP on $2"
      )
      .replace(/^Nạp LP\s+([A-Za-z0-9x/]+)$/i, "Deposit $1 LP")
      .replace(
        /^([A-Za-z0-9x]+)\s*\((\d+)% Spot \/ (\d+)% LP ([A-Za-z0-9]+)(.*)\)$/i,
        "$1 ($2% Spot / $3% $4 LP$5)"
      )
      .replace(/^LP\s+([A-Za-z0-9x/]+)\s+so với Spot$/i, "$1 LP vs Spot")
      .replace(
        /^Thanh khoản tập trung\s+([A-Za-z0-9x/]+)\s+so với giữ Spot$/i,
        "Concentrated $1 liquidity vs holding Spot"
      )
      .replace(/^Tỷ lệ nạp LP\s*\((.+)\)$/i, "LP Deposit Split ($1)")
      .replace(/^HODL đầu kỳ\s*\((.+)\)$/i, "Initial Split HODL ($1)")
      .replace(/^Cảnh báo rủi ro thanh lý\s+([A-Za-z0-9]+)$/i, "$1 Liquidation Risk Alert")
      .replace(
        /^Health Factor giảm xuống dưới ([\d.]+) ở kịch bản sốc này — hãy giảm LTV hoặc bổ sung\s+([A-Za-z0-9x]+)\s+thế chấp\.$/i,
        "Health Factor dropped below $1 in this shock scenario — lower LTV or add $2 collateral."
      )
      .replace(
        /^Hơn 20% vốn vay\s+([A-Za-z0-9x]+)\s+đang nằm ngoài pool LP do tỷ lệ đổi không khớp khung V3 — hãy điều chỉnh tỷ lệ đổi Jupiter để tối ưu vốn\.$/i,
        "Over 20% of borrowed $1 sits idle outside the LP pool due to swap split mismatch — adjust Jupiter swap split for higher efficiency."
      )
      .replace(
        /^Phân bổ đa nhánh\s+([A-Za-z0-9x]+)\s*\((\d+)% Spot \/ (\d+)% LP ([A-Za-z0-9]+)(.*)\) — đồng bộ công thức AST & chuỗi thực thi$/i,
        "Multi-branch $1 allocation ($2% Spot / $3% $4 LP$5) — Single-Source-of-Truth AST model & workflow"
      )
      .replace(
        /^Lãi\/Lỗ ròng:\s*Chiến lược đa nhánh vs 100% Spot\s+([A-Za-z0-9x]+)$/i,
        "Net PnL: Multi-Branch Plan vs 100% Spot $1"
      )
      .replace(/(\b0(?:\.0+)?%)\s*\(Hiện tại\)/gi, "$1 (Spot)")
      .replace(/^Lãi\/Lỗ ròng$/i, "Net PnL")
      .replace(/^LP\s*ròng\s*\((VND|USD|\$)\)$/i, "LP Net ($1)")
      .replace(/^PnL\s*ròng\s*\((VND|USD|\$)\)$/i, "Net PnL ($1)")
      .replace(/^Lãi\s*\/\s*Lỗ\s*ròng(?:\s+LP)?\s*\((VND|USD|\$)\)$/i, "Net PnL ($1)")
      .replace(/^Lời\s*\/\s*Lỗ\s*ròng\s*\((VND|USD|\$)\)$/i, "Net PnL ($1)")
      .replace(/^Lãi\s*\/\s*Lỗ(?:\s+LP)?\s*\((VND|USD|\$|%)\)$/i, "PnL ($1)")
      .replace(/^Lời\s*\/\s*Lỗ\s*\((VND|USD|\$|%)\)$/i, "PnL ($1)")
      .replace(/^Lãi\s*\/\s*Lỗ\s+(VND|USD)$/i, "PnL ($1)")
      .replace(/^Lợi\s*nhuận\s*ròng\s*\((VND|USD|\$|%)\)$/i, "Net Profit ($1)")
      .replace(/^Lợi\s*nhuận\s*\((VND|USD|\$|%)\)$/i, "Profit ($1)")
      .replace(/^Lợi\s*suất\s*ròng\s*\((VND|USD|\$|%)\)$/i, "Net Yield ($1)")
      .replace(/^Lợi\s*suất\s*\((VND|USD|\$|%)\)$/i, "Yield ($1)")
      .replace(/^Giá\s*trị(?:\s*quy\s*đổi)?\s*\((VND|USD|\$)\)$/i, "Value ($1)")
      .replace(/^Giá\s*trị\s+(VND|USD)$/i, "Value ($1)")
      .replace(/^Quy\s*đổi\s*(?:sang\s*)?\(?(VND|USD)\)?$/i, "$1 Equivalent")
      .replace(/^Tổng\s*giá\s*trị\s*\((VND|USD|\$)\)$/i, "Total Value ($1)")
      .replace(/^Tổng\s*\((VND|USD|\$)\)$/i, "Total ($1)")
      .replace(/^Tổng\s+(VND|USD)$/i, "Total ($1)")
      .replace(/^Tài\s*sản\s*thế\s*chấp\s*\((VND|USD|\$)\)$/i, "Collateral ($1)")
      .replace(/^Tài\s*sản\s*thế\s*chấp\s+([A-Za-z0-9x]+)$/i, "$1 Collateral")
      .replace(/^Dư\s*nợ(?:\s*vay)?\s*\((VND|USD|\$)\)$/i, "Debt ($1)")
      .replace(/^Dư\s*nợ\s+([A-Za-z0-9x]+)$/i, "$1 Debt")
      .replace(/^Hệ\s*số\s*sức\s*khỏe\s*\(([^)]+)\)$/i, "Health Factor ($1)")
      .replace(/^Kịch\s*bản(?:\s*sốc)?\s*\(%\)$/i, "Shock (%)")
      .replace(/^Cột\s*mới(?:\s*(#?\d+|\([^)]+\)))?$/i, (_, suffix?: string) =>
        suffix ? `New Column ${suffix}` : "New Column"
      )
      .replace(/^Phí\s*LP\s*\((VND|USD|\$)\)$/i, "LP Fees ($1)")
      .replace(/^So\s*với\s+(HODL|Spot|100%\s*Spot)\s*\((VND|USD|\$)\)$/i, "vs $1 ($2)")
      .replace(
        /^Tỷ trọng Stake\s+([A-Za-z0-9]+)\s*\(([A-Za-z0-9x]+)\)\s*\(%\)$/i,
        "$1 Stake ($2) Share (%)"
      )
      .replace(/^Lãi Stake\s+([A-Za-z0-9]+)$/i, "$1 Staking Yield")
      .replace(/^Stake\s+([A-Za-z0-9]+)\s*\(([A-Za-z0-9x]+)\)$/i, "$1 Stake ($2)")
      .replace(/^PnL Stake\s+([A-Za-z0-9x]+)$/i, "$1 Stake PnL")
      .replace(/^Mua\s+([A-Za-z0-9x]+)\s*\(cho\s+([A-Za-z0-9]+)\)$/i, "Buy $1 (for $2)")
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)\s+để stake\s+([A-Za-z0-9]+)$/i,
        "Swap $1 → $2 via $3 for $4 staking"
      )
      .replace(/^Cắt lỗ\s+([A-Za-z0-9x]+)\s*\(%\)$/i, "$1 Stop Loss (%)")
      .replace(/^Chốt lời\s+([A-Za-z0-9x]+)\s*\(%\)$/i, "$1 Take Profit (%)")
      .replace(/^So với 100% Spot\s+([A-Za-z0-9x]+)$/i, "vs 100% Spot $1")
      .replace(
        /^Sốc giá thị trường\s*\(([+-]?\d+(?:\.\d+)?)%\s*đến\s*([+-]?\d+(?:\.\d+)?)%\)$/i,
        "Market Shock Matrix ($1% to $2%)"
      )
      .replace(/^PnL\s+([A-Za-z0-9x]+)$/i, "$1 PnL")
      .replace(
        /^Danh mục không đòn bẩy\s+(\$[\d.,A-Za-z]+)(.*)$/i,
        (_, cap: string, rest: string) =>
          `Unleveraged ${cap} portfolio${rest
            .replace(/Stake\s+([A-Za-z0-9]+)\s+(\d+(?:\.\d+)?)%\/năm/gi, "$1 Stake $2% APY")
            .replace(/%\/năm/gi, "% APR")}`
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)\s*\((.+)\)$/i,
        "Swap $1 → $2 via $3 ($4)"
      )
      .replace(
        /^Spot\s+([A-Za-z0-9x]+)\s+vs\s+LP\s+([A-Za-z0-9x/]+)$/i,
        "Spot $1 vs $2 LP"
      )
      .replace(
        /^So sánh Spot\s+([A-Za-z0-9x]+)\s+vs\s+LP\s+([A-Za-z0-9x/]+)$/i,
        "Spot $1 vs $2 LP"
      )
      .replace(
        /^Đường cong PnL:\s*Spot\s+([A-Za-z0-9x]+)\s+vs\s+LP\s+([A-Za-z0-9x/]+)$/i,
        "PnL Curve: Spot $1 vs $2 LP"
      )
      .replace(
        /^So sánh\s+(\$[\d.,A-Za-z]+)\s+vào Spot\s+([A-Za-z0-9x]+)\s+hay LP\s+([A-Za-z0-9x/]+)\s*\((.+?),\s*(\d+)\s*ngày\)$/i,
        "Head-to-head $1: 100% Spot $2 vs $3 CLMM LP ($4, $5d)"
      )
      .replace(
        /^Phương án thực thi\s*\(0=Spot\s+([A-Za-z0-9x]+),\s*1=LP\s+([A-Za-z0-9x]+)\)$/i,
        "Execute $2 LP (Off = Spot $1)"
      )
      .replace(
        /^Thực thi LP\s+([A-Za-z0-9x]+)\s*\(tắt\s*=\s*Spot\s+([A-Za-z0-9x]+)\)$/i,
        "Execute $1 LP (Off = Spot $2)"
      )
      .replace(
        /^Execution Mode\s*\(0=Spot\s+([A-Za-z0-9x]+),\s*1=([A-Za-z0-9x]+)\s+LP\)$/i,
        "Execute $2 LP (Off = Spot $1)"
      )
      .replace(
        /^Giá\s+([A-Za-z0-9x]+)\s+ra ngoài khung\s+([^:]+):\s*vị thế LP chuyển 100% sang một tài sản và tạm dừng tích phí \(0%\)\.?$/i,
        "$1 price exited $2: LP shifted 100% into one asset and fee accrual paused (0%)."
      )
      .replace(/^Lỗ tối đa\s*(-?\d+%)\s*\(LP\s+([A-Za-z0-9x]+)\)$/i, "Max Loss $1 ($2 LP)")
      .replace(/^Lỗ tối đa\s*(-?\d+%)\s*\(([A-Za-z0-9x]+)\)$/i, "Max Loss $1 ($2)")
      .replace(/^Chênh lệch LP vs\s+([A-Za-z0-9x]+)$/i, "LP vs $1 Delta")
      .replace(
        /^Phương án A:\s*Đổi\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)$/i,
        "Option A: Swap $1 → $2 via $3"
      )
      .replace(
        /^Phương án B:\s*Đổi phần\s+([A-Za-z0-9x]+)\s+nạp LP qua\s+([A-Za-z0-9]+)$/i,
        "Option B: Swap $1 leg for LP via $2"
      )
      .replace(
        /^Phương án B:\s*Nạp cặp\s+([A-Za-z0-9x/]+)\s+trên\s+([A-Za-z0-9\s]+)$/i,
        "Option B: Add $1 LP on $2"
      )
      .replace(
        /^LP\s+([A-Za-z0-9]+)\s*\(([A-Za-z0-9x]+[+/][A-Za-z0-9x]+)\)$/i,
        "$1 LP ($2)"
      )
      .replace(/^Spot\s+([A-Za-z0-9x]+)$/i, "$1 Spot")
      .replace(/^Mua Spot\s+([A-Za-z0-9x]+)\s+giữ dài hạn$/i, "Swap USDC → Spot $1")
      .replace(
        /^Nhánh Spot\s+([A-Za-z0-9x]+)\s+độc lập, khớp đúng tỷ trọng thanh trượt$/i,
        "Standalone Spot $1 allocation synced with your slider"
      )
      .replace(/^Đổi phần\s+([A-Za-z0-9x]+)\s+nạp LP V3$/i, "Prep Swap USDC → $1 for V3 LP")
      .replace(
        /^Chỉ đổi đúng nửa\s+([A-Za-z0-9x]+)\s+cần thiết theo khung giá, giữ lại\s+([A-Za-z0-9x]+)\s+ghép cặp LP$/i,
        "Converts only the exact V3 LP $1 side, keeping $2 for LP pairing"
      )
      .replace(
        /^Nạp LP CLMM\s+([A-Za-z0-9x/]+)\s+trên\s+([A-Za-z0-9]+)$/i,
        "Open $1 CLMM LP on $2"
      )
      .replace(
        /^Mô hình đa nhánh bảo toàn 100% tổng vốn\s+(\$[\d,]+):\s*công thức CLMM V3 chính xác, chỉ swap đúng phần\s+([A-Za-z0-9x]+)\s+cần thiết cho LP\.$/i,
        "Capital-conserving multi-branch model ($1): closed-form V3 CLMM math, swapping only the exact $2 leg needed for LP."
      )
      .replace(/^Tỷ lệ LTV sau lãi vay\s*\(([A-Za-z0-9]+)\)$/i, "Accrued Collateral LTV ($1)")
      .replace(
        /^Thanh lý kích hoạt khi LTV chạm ngưỡng thanh lý của\s+([A-Za-z0-9]+)$/i,
        "Liquidation triggers when LTV reaches the $1 liquidation threshold"
      )
      .replace(
        /^Đường cong Lợi nhuận ròng:\s*Chuỗi liên kết vs Giữ\s+([A-Za-z0-9x]+)$/i,
        "Net PnL Curve: Composable Chain vs Hold $1"
      )
      .replace(/^(?:Kịch bản giá|Biến động giá)\s+([A-Za-z0-9x]+)$/i, "$1 Price Shock")
      .replace(/^Chỉ giữ\s+([A-Za-z0-9x]+)$/i, "Hold $1 Only")
      .replace(
        /^Phân bổ vốn vay\s+([A-Za-z0-9x]+)\s*\(LP\s+([A-Za-z0-9]+)\s*\+\s*Khiên PAXG\)$/i,
        "Borrowed $1 Deployment ($2 LP + PAXG Shield)"
      )
      .replace(
        /^Phân bổ vốn toàn chuỗi\s*\(LP\s+([A-Za-z0-9]+)\s*\+\s*Khiên PAXG\)$/i,
        "Full-Chain Capital Allocation ($1 LP + PAXG Shield)"
      )
      .replace(
        /^Phân bổ vốn vay\s+([A-Za-z0-9x]+)\s*\(Khiên PAXG\s*&\s*Dự phòng\)$/i,
        "Borrowed $1 Allocation (PAXG Shield & Reserve)"
      )
      .replace(/^Vốn nạp LP\s+([A-Za-z0-9]+)$/i, "$1 LP Capital")
      .replace(/^([A-Za-z0-9x]+)\s+dự phòng ngoài LP$/i, "Residual $1 Outside LP")
      .replace(/^([A-Za-z0-9x]+)\s+dự phòng$/i, "$1 Reserve")
      .replace(
        /^Phân bổ vốn toàn chuỗi\s*\(([A-Za-z0-9x]+)\s+thế chấp\s*&\s*Vốn vay LP\s+([A-Za-z0-9]+)\)$/i,
        "Full-Chain Capital Structure ($1 Collateral & $2 LP)"
      )
      .replace(/^Vốn chủ thế chấp ròng\s*\(([A-Za-z0-9]+)\)$/i, "Net Unencumbered Collateral ($1)")
      .replace(
        /^Vốn vay\s+([A-Za-z0-9x]+)\s+triển khai\s*\(([A-Za-z0-9]+)\s+LP\)$/i,
        "Borrowed $1 Deployed ($2 LP)"
      )
      .replace(
        /^Cơ cấu tài sản thế chấp\s*&\s*Nợ vay\s+([A-Za-z0-9]+)$/i,
        "$1 Collateral & Debt Structure"
      )
      .replace(/^Vốn chủ ròng\s+([A-Za-z0-9]+)$/i, "$1 Net Equity")
      .replace(/^Nợ vay\s+([A-Za-z0-9x]+)\s*\+\s*Lãi$/i, "$1 Debt + Interest")
      .replace(
        /^Bảng sốc giá\s+([A-Za-z0-9x]+)\s*\(([+-]?\d+(?:\.\d+)?)%\s*đến\s*([+-]?\d+(?:\.\d+)?)%\)$/i,
        "$1 Price Shock Matrix ($2% to $3%)"
      )
      .replace(/^vs Giữ\s+([A-Za-z0-9x]+)$/i, "vs Hold $1")
      // Composable DeFi Chain & Borrow Fallback Execution Step titles/subtitles (VI -> EN)
      .replace(
        /^Stake\s+([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)\s+nhận\s+([A-Za-z0-9x]+)$/i,
        "Stake $1 via $2 for $3"
      )
      .replace(
        /^Tích lũy lợi suất staking thanh khoản trên\s+([A-Za-z0-9]+)\s+cho toàn bộ lượng\s+([A-Za-z0-9x]+)\s+ban đầu$/i,
        "Earn liquid staking yield on $1 across your entire $2 principal"
      )
      .replace(
        /^Tích lũy lợi suất staking thanh khoản trên\s+([A-Za-z0-9]+)\s+cho phần vốn\s+([A-Za-z0-9x]+)$/i,
        "Earn liquid staking yield on $1 across your $2 leg"
      )
      .replace(
        /^Thế chấp\s+([A-Za-z0-9x]+)\s+trên\s+([A-Za-z0-9]+)\s+vay\s+([A-Za-z0-9x]+)$/i,
        "Collateralize $1 on $2 & Borrow $3"
      )
      .replace(
        /^Thế chấp toàn bộ\s+([A-Za-z0-9x]+)\s*\(từ\s+([A-Za-z0-9x]+)\s+đã stake\)\s*để vay\s+([A-Za-z0-9x]+)\s+theo tỷ lệ LTV$/i,
        "Post all staked $1 collateral (from staked $2) to draw $3 per LTV"
      )
      .replace(
        /^Thế chấp tách biệt toàn bộ\s+([A-Za-z0-9x]+)\s+để vay\s+([A-Za-z0-9x]+)\s+theo tỷ lệ LTV trên thanh trượt$/i,
        "Post isolated $1 collateral and draw $2 per your LTV slider"
      )
      .replace(
        /^Phân bổ phần khiên phòng vệ sang vàng RWA PAXG giảm sụt giảm khi\s+([A-Za-z0-9x]+)\s+biến động$/i,
        "Allocate defensive shield weight into tokenized gold PAXG to dampen $1 drawdowns"
      )
      .replace(
        /^Đổi\s+([A-Za-z0-9x]+)\s+sang\s+([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)$/i,
        "Swap $1 to $2 via $3"
      )
      .replace(
        /^Hoán đổi phần\s+([A-Za-z0-9x]+)\s+vay được sang\s+([A-Za-z0-9x]+)\s+để chuẩn bị ghép cặp nạp LP$/i,
        "Convert the chosen share of borrowed $1 into $2 for LP pairing"
      )
      .replace(
        /^Tỷ trọng Thế chấp\s+([A-Za-z0-9]+)\s*\(%\)$/i,
        "$1 Collateral Share (%)"
      )
      .replace(
        /^Lỗ sập\s*-(\d+(?:\.\d+)?)%\s*\(chưa phí\)$/i,
        "Crash -$1% (ex-fees)"
      )
      .replace(
        /^Ngưỡng trả nợ\s+([A-Za-z0-9]+)\s*\(%\)$/i,
        "$1 Repay Trigger (%)"
      )
      .replace(
        /^Trả nợ\s+([A-Za-z0-9]+)\s+hạ LTV$/i,
        "Repay $1 Debt to Lower LTV"
      )
      .replace(
        /^Kích hoạt khi\s+([A-Za-z0-9x]+)\s+giảm\s*≥\s*((?:\d+(?:\.\d+)?)|\{\{[^}]+\}\})%$/i,
        "Triggers if $1 drops ≥ $2%"
      )
      .replace(
        /^Backtest 90 ngày\s*·\s*Nhánh LP\s*\(([^)]+)\)$/i,
        "90d Backtest · LP Leg ($1)"
      )
      .replace(
        /^Nạp LP\s+([A-Za-z0-9x/]+)\s+trên\s+([A-Za-z0-9]+)$/i,
        "Deposit $1 CLMM LP on $2"
      )
      .replace(
        /^Ghép cặp\s+([A-Za-z0-9x]+)\s+và phần\s+([A-Za-z0-9x]+)\s+còn lại vào pool thanh khoản tập trung\s+([A-Za-z0-9]+)$/i,
        "Pair $1 and remaining $2 into concentrated $3 liquidity"
      )
      .replace(
        /^Mua tài sản thế chấp\s+([A-Za-z0-9x]+)\s+qua Jupiter v6$/i,
        "Acquire $1 Collateral via Jupiter v6"
      )
      .replace(
        /^Đổi USDC →\s*([A-Za-z0-9x]+)\s+theo vốn tự có trên thanh trượt$/i,
        "Swap USDC → $1 matching your equity slider"
      )
      .replace(
        /^Thế chấp\s+([A-Za-z0-9x]+)\s*&\s*vay USDC trên Kamino Lend$/i,
        "Collateralize $1 & Borrow USDC on Kamino"
      )
      .replace(
        /^Nạp\s+([A-Za-z0-9x]+)\s+thế chấp và vay USDC theo mức đòn bẩy đã chọn \(ngưỡng thanh lý (\d+(?:\.\d+)?)%\)$/i,
        "Deposit $1 collateral and borrow USDC at selected leverage ($2% liq. threshold)"
      )
      .replace(
        /^Mô phỏng dòng tiền CLMM V3\s+([A-Za-z0-9x/]+),\s*lãi vay Kamino,\s*Health Factor\s*&\s*giá thanh lý$/i,
        "$1 exact V3 CLMM carry, borrow interest, Health Factor & liquidation simulator"
      )
      .replace(/^Phòng thí nghiệm Vay & Dòng tiền LP\s+([A-Za-z0-9x/]+)$/i, "$1 Borrow + LP Cashflow Lab")
      .replace(/^Bậc thang DCA & Chốt lời\s+([A-Za-z0-9x/]+)$/i, "$1 DCA & Exit Ladder")
      .replace(
        /^Mô phỏng dòng tiền CLMM V3, lãi vay, Health Factor & giá thanh lý\s+([A-Za-z0-9x/]+)$/i,
        "$1 exact V3 CLMM carry, borrow interest, Health Factor & liquidation simulator"
      )
      .replace(
        /^Kế hoạch rải lệnh bắt đáy DCA theo trọng số so với mua 1 lần\s+([A-Za-z0-9x/]+)$/i,
        "$1 weighted dip-buying ladder vs lump-sum spot breakeven planner"
      )
      .replace(
        /^Tỷ lệ LTV thế chấp \(Ngưỡng thanh lý (\d+(?:\.\d+)?)%\)$/i,
        "Collateral LTV Ratio ($1% Liq. Threshold)"
      )
      .replace(/^Cảnh báo thanh lý \(HF < ([\d.]+)\)$/i, "Liquidation Alert (HF < $1)")
      .replace(
        /^Hệ số sức khỏe tài sản thế chấp xuống dưới ([\d.]+) \(LTV ≥ (\d+(?:\.\d+)?)%\) ở kịch bản sốc này — vị thế sẽ bị thanh lý\.$/i,
        "Collateral Health Factor dropped below $1 (LTV >= $2%) under this shock — position gets liquidated."
      )
      .replace(/^So với giữ (\d+(?:\.\d+)?)\s+([A-Za-z0-9x]+)$/i, "vs Hold $1 $2")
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
      .replace(/^(?:Kịch bản giá|Biến động giá)\s+([A-Za-z0-9x]+)\s*\(%\)$/i, "$1 Price Shock (%)")
      .replace(/^Tỷ lệ\s+([A-Za-z0-9x]+)\s+trong khiên\s*\(%\)$/i, "$1 % of Shield")
      .replace(/^Giá trị\s+([A-Za-z0-9x]+)$/i, "$1 Value")
      .replace(/^Vốn Spot\s+([A-Za-z0-9x/]+)$/i, "$1 Spot Capital")
      .replace(/^Vốn LP\s+([A-Za-z0-9x/]+)$/i, "$1 LP Capital")
      .replace(/^Giá\s+([A-Za-z0-9x]+)\s*\((VND|USD|\$)\)$/i, "$1 Price ($2)")
      .replace(/^Giá\s*\((VND|USD|\$)\)$/i, "Price ($1)")
      .replace(/^Giá\s+([A-Za-z0-9x]+)$/i, "$1 Price")
      .replace(/^Tỷ trọng Spot\s+([A-Za-z0-9x/]+)\s*\(%\)$/i, "$1 Spot Share (%)")
      .replace(/^Tỷ trọng LP\s+([A-Za-z0-9x/]+)\s*\(%\)$/i, "$1 LP Share (%)")
      .replace(/^Tỷ trọng\s+([A-Za-z0-9x/]+)(?:\s*\(%\))?$/i, "$1 Share (%)")
      .replace(/^Tỷ lệ nạp vốn LP V3\s*\((.+)\)$/i, "V3 LP Capital Split ($1)")
      .replace(/^Phần\s+([A-Za-z0-9x]+)\s+nạp LP$/i, "$1 LP Deposit")
      .replace(/^HODL rổ LP đầu kỳ\s*\((.+)\)$/i, "Initial LP Inventory HODL ($1)")
      .replace(/^Mua Spot\s+([A-Za-z0-9x]+)$/i, "Buy Spot $1")
      .replace(/^Mua\s+([A-Za-z0-9x]+)$/i, "Buy $1")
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
      .replace(/Đạt (\d+\/\d+)/g, "$1 passed")
      .replace(/(\d+) lưu ý cần biết/g, (_, n: string) =>
        `${n} ${Number(n) === 1 ? "warning" : "warnings"} to note`
      )
      .replace(/(\d+) rủi ro nghiêm trọng/g, (_, n: string) =>
        `${n} critical ${Number(n) === 1 ? "risk" : "risks"}`
      )
      .replace(/Trượt giá thật (<?\d+(?:\.\d+)?%)/g, "Live slippage $1")
      .replace(/Trượt giá (<?\d+(?:\.\d+)?%)/g, "Slippage $1")
      .replace(/^Nếu\s+(.+)$/i, "If $1")
      .replace(/^Khi\s+(.+)$/i, "When $1")
      .replace(/^Lặp(?:\s+lại)?\s*(?:×|x)\s*(\d+)$/i, "Loop ×$1")
      .replace(/^Lặp(?:\s+lại)?\s+(\d+)\s*(?:vòng|lần)$/i, "Loop ×$1")
      .replace(/^Chốt lời\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i, "Take Profit $1 → $2")
      .replace(/^Cắt lỗ\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i, "Stop Loss $1 → $2")
      .replace(
        /^Chốt lời\s+([A-Za-z0-9x]+)\s+về\s+([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)\s+khi đạt mục tiêu$/i,
        "Take profit on $1 into $2 via $3 at target"
      )
      .replace(
        /^Cắt lỗ\s+([A-Za-z0-9x]+)\s+về\s+([A-Za-z0-9x]+)\s+qua\s+([A-Za-z0-9]+)\s+khi chạm ngưỡng$/i,
        "Stop loss on $1 into $2 via $3 at stop"
      )
      .replace(
        /^Hoán đổi\s+([A-Za-z0-9x]+)\s+vay sang\s+([A-Za-z0-9x]+)\s+để lặp lại vòng thế chấp$/i,
        "Swap borrowed $1 back to $2 for the next loop"
      )
      .replace(/🟢 AN TOÀN/g, "🟢 SAFE")
      .replace(/🟡 CẨN TRỌNG/g, "🟡 CAUTION")
      .replace(/🔴 NGUY HIỂM/g, "🔴 HIGH RISK");
  }

  const exact = EN_TO_VI.get(trimmed) ?? EN_TO_VI_LOWER.get(trimmed.toLowerCase());
  if (exact) return exact;
  return trimmed
    .replace(/^Demo \$1K Wallet (?:Surgery|Rebalance)$/i, "Tái cân bằng Ví Demo $1K")
    .replace(/^(?:Surgery|Rebalance)\s*·\s*Demo \$1K(?:\s+Wallet)?$/i, "Tái cân bằng Ví Demo $1K")
    .replace(/^(?:Surgery|Rebalance)\s*·\s*(.+)$/i, "Tái cân bằng $1")
    .replace(/Demo \$1K Wallet/gi, "Ví Demo $1K")
    .replace(/^Wallet (?:Surgery|Rebalance)\s*·\s*(.+)$/i, "Tái cân bằng Ví · $1")
    // Composable DeFi Chain dynamic templates (EN -> VI)
    .replace(
      /^(\d+)-Step\s+Chain\s*\+\s*(\d+(?:\.\d+)?)%\s+PAXG\s+Gold\s+Shield(.*)$/i,
      "Chuỗi $1 bước + Khiên vàng PAXG $2%$3"
    )
    .replace(/^(\d+)-Step\s+Chain\s*·\s*(.+)$/i, "Chuỗi $1 bước · $2")
    .replace(/^(\d+)-Step\s+Chain$/i, "Chuỗi $1 bước")
    .replace(/^([A-Za-z0-9\s]+(?:→\s*[A-Za-z0-9\s]+)+)\s+Chain(?:\.\.\.)?$/i, "Chuỗi $1")
    .replace(
      /^(.+?)\s*·\s*([A-Za-z0-9x]+)\s*\(isolated\s+([A-Za-z0-9x]+)\s+collateral\)$/i,
      "$1 · $2 ($3 thế chấp tách biệt)"
    )
    .replace(
      /^Composable\s+(.+?)\s+model for\s+([A-Za-z0-9x]+):\s*isolated collateral,\s*([A-Za-z0-9]+)\s+liquidation\s*&\s*V3 CLMM LP synced to execution pipeline(?:\.\.\.)?$/i,
      "Mô hình liên kết $1 cho $2: tài sản thế chấp tách biệt, thanh lý $3 & phí CLMM V3 đồng bộ quy trình thực thi"
    )
    .replace(
      /^([A-Za-z0-9x]+)\s+collateral on\s+([A-Za-z0-9]+)\s+is strictly isolated from\s+([A-Za-z0-9]+)\s+LP;\s*LP fee accrual drops to 0 out of range and V3 IL is always <= 0 vs HODL\.?$/i,
      "Tài sản thế chấp $1 trên $2 được tách biệt hoàn toàn khỏi LP $3; phí LP về 0 khi giá ra ngoài khung và IL luôn <= 0 so với HODL."
    )
    .replace(/^Initial\s+([A-Za-z0-9x]+)\s+Principal$/i, "Số lượng $1 ban đầu")
    .replace(/^([A-Za-z0-9]+)\s+Staked Collateral \(%\)$/i, "Tỷ trọng Stake $1 (%)")
    .replace(
      /^([A-Za-z0-9x]+)\s+Principal Split\s*\(Staked vs Direct LP\)$/i,
      "Phân bổ $1 gốc (Stake & LP trực tiếp)"
    )
    .replace(/^([A-Za-z0-9]+)\s+Stake\s*→\s*([A-Za-z0-9]+)$/i, "Stake $1 → $2")
    .replace(/^Direct\s+([A-Za-z0-9x]+)\s+to\s+([A-Za-z0-9]+)\s+LP$/i, "$1 trực tiếp vào LP $2")
    .replace(/^([A-Za-z0-9]+)\s+Staking APY \(%\)$/i, "Lãi suất Stake $1 (%/năm)")
    .replace(/^([A-Za-z0-9]+)\s+Borrow LTV \(%\)$/i, "Tỷ lệ vay LTV $1 (%)")
    .replace(/^([A-Za-z0-9]+)\s+([A-Za-z0-9x]+)\s+Borrow APR \(%\)$/i, "Lãi vay $2 $1 (%/năm)")
    .replace(/^([A-Za-z0-9]+)\s+(?:Liq\.|Liquidation)\s+Threshold \(%\)$/i, "Ngưỡng thanh lý $1 (%)")
    .replace(/^([A-Za-z0-9x]+)\s+Depeg Stress \(%\)$/i, "Lệch neo $1 (%)")
    .replace(
      /^([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+Swap Split\s*\(([A-Za-z0-9]+)\)$/i,
      "Tỷ lệ đổi $1 → $2 ($3)"
    )
    .replace(
      /^([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+Swap\s*\(([A-Za-z0-9]+)\)$/i,
      "Đổi $1 → $2 ($3)"
    )
    .replace(/^([A-Za-z0-9]+)\s+LP Lower Bound \(%\)$/i, "Biên dưới LP $1 (%)")
    .replace(/^([A-Za-z0-9]+)\s+LP Upper Bound \(%\)$/i, "Biên trên LP $1 (%)")
    .replace(/^([A-Za-z0-9]+)\s+CLMM LP Range \(±%\)$/i, "Khung giá LP $1 (±%)")
    .replace(/^([A-Za-z0-9]+)\s+Pool Reference APR \(%\)$/i, "APR nền pool $1 (%)")
    .replace(/^([A-Za-z0-9x]+)\s+Price Shock \(%\)$/i, "Kịch bản giá $1 (%)")
    .replace(/^([A-Za-z0-9x]+)\s+Price Shock$/i, "Kịch bản giá $1")
    .replace(/^([A-Za-z0-9x]+)\s*%\s+of Shield$/i, "Tỷ lệ $1 trong khiên (%)")
    .replace(/^([A-Za-z0-9]+)\s+Liquidation Price$/i, "Giá thanh lý $1")
    .replace(/^Isolated\s+([A-Za-z0-9x]+)\s+collateral$/i, "Tài sản thế chấp tách biệt ($1)")
    .replace(/^Position Value\s*\(([A-Za-z0-9x]+)\)$/i, "Giá trị vị thế ($1)")
    .replace(/^([A-Za-z0-9]+)\s+Health Factor$/i, "Health Factor ($1)")
    .replace(/^([A-Za-z0-9]+)\s+Liquidation Risk$/i, "Rủi ro thanh lý $1")
    .replace(
      /^Health Factor below ([\d.]+) here — lower LTV or add\s+([A-Za-z0-9x]+)\s+collateral\.$/i,
      "Health Factor dưới $1 ở kịch bản này — giảm LTV hoặc thêm $2 thế chấp."
    )
    .replace(
      /^Over 20% of borrowed\s+([A-Za-z0-9x]+)\s+sits outside LP — adjust Jupiter swap split\.$/i,
      "Hơn 20% $1 vay chưa vào pool LP — chỉnh tỷ lệ đổi Jupiter để tối ưu."
    )
    .replace(/^([A-Za-z0-9]+)\s+LTV$/i, "LTV $1")
    .replace(/^PnL vs Hold\s+([A-Za-z0-9x]+)$/i, "PnL so với giữ $1")
    .replace(/^PnL vs 100% Spot\s+([A-Za-z0-9x]+)$/i, "PnL so với 100% Spot $1")
    .replace(/^([A-Za-z0-9x]+)\s+PnL Curve$/i, "PnL theo giá $1")
    .replace(/^Hold\s+([A-Za-z0-9x]+)$/i, "Giữ $1")
    .replace(/^vs Hold\s+([A-Za-z0-9x]+)$/i, "So với giữ $1")
    .replace(/^([A-Za-z0-9x]+)\s+Price Shocks$/i, "Sốc giá $1")
    .replace(/^90d Backtest\s*\((.+)\)$/i, "Backtest 90 ngày ($1)")
    .replace(/^([A-Za-z0-9x/]+)\s+Check$/i, "Đánh giá $1")
    .replace(/^Verify\s+([A-Za-z0-9x/]+)$/i, "Kiểm tra $1")
    .replace(
      /^On-chain check, live slippage & stop-loss for\s+([A-Za-z0-9x]+)$/i,
      "Kiểm tra on-chain, trượt giá & cắt lỗ $1"
    )
    .replace(/^Safe\s*·\s*(\d+\/\d+)\s+passed$/i, "An toàn · $1 đạt")
    .replace(/^Note\s*·\s*(\d+)\s+warnings?$/i, "Lưu ý · $1 cảnh báo")
    .replace(/^High risk\s*·\s*(\d+)\s+issues?$/i, "Rủi ro cao · $1 cảnh báo")
    .replace(/^Borrowed\s+([A-Za-z0-9x]+)\s+Split$/i, "Phân bổ $1 vay")
    .replace(/^Net Collateral\s*\(([A-Za-z0-9]+)\)$/i, "Thế chấp ròng ($1)")
    .replace(/^Borrowed\s+([A-Za-z0-9x]+)\s*\(([A-Za-z0-9]+)\s+LP\)$/i, "$1 vay ($2 LP)")
    .replace(/^([A-Za-z0-9]+)\s+Collateral\s*&\s*Debt$/i, "Thế chấp & Nợ $1")
    .replace(/^([A-Za-z0-9x]+)\s+Debt$/i, "Nợ $1")
    .replace(
      /^Stake\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+on\s+([A-Za-z0-9]+)$/i,
      "Stake $1 → $2 trên $3"
    )
    .replace(
      /^Supply\s+([A-Za-z0-9x]+)\s*·\s*Borrow\s+([A-Za-z0-9x]+)$/i,
      "Thế chấp $1 · Vay $2"
    )
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)$/i,
      "Đổi $1 → $2 qua $3"
    )
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s*\(LP\)$/i,
      "Đổi $1 → $2 (LP)"
    )
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i,
      "Đổi $1 → $2"
    )
    .replace(
      /^Add\s+([A-Za-z0-9x/]+)\s+LP on\s+([A-Za-z0-9\s]+)$/i,
      "Nạp cặp $1 trên $2"
    )
    .replace(/^Deposit\s+([A-Za-z0-9x/]+)\s+LP$/i, "Nạp LP $1")
    .replace(
      /^([A-Za-z0-9x]+)\s*\((\d+)% Spot \/ (\d+)% ([A-Za-z0-9]+) LP(.*)\)$/i,
      "$1 ($2% Spot / $3% LP $4$5)"
    )
    .replace(/^([A-Za-z0-9x/]+)\s+LP vs Spot$/i, "LP $1 so với Spot")
    .replace(
      /^Concentrated\s+([A-Za-z0-9x/]+)\s+liquidity vs holding Spot$/i,
      "Thanh khoản tập trung $1 so với giữ Spot"
    )
    .replace(/^LP Deposit Split\s*\((.+)\)$/i, "Tỷ lệ nạp LP ($1)")
    .replace(/^Initial Split HODL\s*\((.+)\)$/i, "HODL đầu kỳ ($1)")
    .replace(/^([A-Za-z0-9]+)\s+Liquidation Risk Alert$/i, "Cảnh báo rủi ro thanh lý $1")
    .replace(
      /^Health Factor dropped below ([\d.]+) in this shock scenario — lower LTV or add\s+([A-Za-z0-9x]+)\s+collateral\.$/i,
      "Health Factor giảm xuống dưới $1 ở kịch bản sốc này — hãy giảm LTV hoặc bổ sung $2 thế chấp."
    )
    .replace(
      /^Over 20% of borrowed\s+([A-Za-z0-9x]+)\s+sits idle outside the LP pool due to swap split mismatch — adjust Jupiter swap split for higher efficiency\.$/i,
      "Hơn 20% vốn vay $1 đang nằm ngoài pool LP do tỷ lệ đổi không khớp khung V3 — hãy điều chỉnh tỷ lệ đổi Jupiter để tối ưu vốn."
    )
    .replace(
      /^Multi-branch\s+([A-Za-z0-9x]+)\s+allocation\s*\((\d+)% Spot \/ (\d+)% ([A-Za-z0-9]+) LP(.*)\) — Single-Source-of-Truth AST model & workflow$/i,
      "Phân bổ đa nhánh $1 ($2% Spot / $3% LP $4$5) — đồng bộ công thức AST & chuỗi thực thi"
    )
    .replace(
      /^Net PnL:\s*Multi-Branch Plan vs 100% Spot\s+([A-Za-z0-9x]+)$/i,
      "Lãi/Lỗ ròng: Chiến lược đa nhánh vs 100% Spot $1"
    )
    .replace(/(\b0(?:\.0+)?%)\s*\(Spot\)/gi, "$1 (Hiện tại)")
    .replace(/^LP\s*Net\s*\((VND|USD|\$)\)$/i, "LP ròng ($1)")
    .replace(/^Net\s*PnL\s*\((VND|USD|\$)\)$/i, "PnL ròng ($1)")
    .replace(/^Profit\s*\/\s*Loss\s*\((VND|USD|\$|%)\)$/i, "Lãi/Lỗ ($1)")
    .replace(/^Net\s*Profit\s*\((VND|USD|\$|%)\)$/i, "Lợi nhuận ròng ($1)")
    .replace(/^Profit\s*\((VND|USD|\$|%)\)$/i, "Lợi nhuận ($1)")
    .replace(/^Net\s*(?:Yield|Return)\s*\((VND|USD|\$|%)\)$/i, "Lợi suất ròng ($1)")
    .replace(/^(?:Yield|Return)\s*\((VND|USD|\$|%)\)$/i, "Lợi suất ($1)")
    .replace(/^(?:Converted\s+)?Value\s*\((VND|USD|\$)\)$/i, "Giá trị ($1)")
    .replace(/^(VND|USD)\s+(?:Equivalent|Value)$/i, "Quy đổi $1")
    .replace(/^Total\s*Value\s*\((VND|USD|\$)\)$/i, "Tổng giá trị ($1)")
    .replace(/^Total\s*\((VND|USD|\$)\)$/i, "Tổng ($1)")
    .replace(/^Collateral\s*\((VND|USD|\$)\)$/i, "Tài sản thế chấp ($1)")
    .replace(/^([A-Za-z0-9x]+)\s+Collateral$/i, "Tài sản thế chấp $1")
    .replace(/^Debt\s*\((VND|USD|\$)\)$/i, "Dư nợ ($1)")
    .replace(/^Health\s*Factor\s*\(HF\)$/i, "Hệ số sức khỏe (HF)")
    .replace(/^(?:Scenario|Shock)\s*\(%\)$/i, "Kịch bản (%)")
    .replace(/^New\s+Column(?:\s*(#?\d+|\([^)]+\)))?$/i, (_, suffix?: string) =>
      suffix ? `Cột mới ${suffix}` : "Cột mới"
    )
    .replace(/^LP\s*Fees\s*\((VND|USD|\$)\)$/i, "Phí LP ($1)")
    .replace(/^vs\s+(HODL|Spot|100%\s*Spot)\s*\((VND|USD|\$)\)$/i, "So với $1 ($2)")
    .replace(
      /^([A-Za-z0-9]+)\s+Stake\s*\(([A-Za-z0-9x]+)\)\s+Share\s*\(%\)$/i,
      "Tỷ trọng Stake $1 ($2) (%)"
    )
    .replace(/^([A-Za-z0-9]+)\s+Staking Yield$/i, "Lãi Stake $1")
    .replace(/^([A-Za-z0-9]+)\s+Stake\s*\(([A-Za-z0-9x]+)\)$/i, "Stake $1 ($2)")
    .replace(/^([A-Za-z0-9x]+)\s+Stake PnL$/i, "PnL Stake $1")
    .replace(/^Buy\s+([A-Za-z0-9x]+)\s*\(for\s+([A-Za-z0-9]+)\)$/i, "Mua $1 (cho $2)")
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)\s+for\s+([A-Za-z0-9]+)\s+staking$/i,
      "Đổi $1 → $2 qua $3 để stake $4"
    )
    .replace(/^([A-Za-z0-9x]+)\s+Stop Loss \(%\)$/i, "Cắt lỗ $1 (%)")
    .replace(/^([A-Za-z0-9x]+)\s+Take Profit \(%\)$/i, "Chốt lời $1 (%)")
    .replace(/^vs 100% Spot\s+([A-Za-z0-9x]+)$/i, "So với 100% Spot $1")
    .replace(
      /^Market Shock Matrix\s*\(([+-]?\d+(?:\.\d+)?)%\s*to\s*([+-]?\d+(?:\.\d+)?)%\)$/i,
      "Sốc giá thị trường ($1% đến $2%)"
    )
    .replace(/^([A-Za-z0-9x]+)\s+PnL$/i, "PnL $1")
    .replace(
      /^Unleveraged\s+(\$[\d.,A-Za-z]+)\s+portfolio(.*)$/i,
      (_, cap: string, rest: string) =>
        `Danh mục không đòn bẩy ${cap}${rest
          .replace(/([A-Za-z0-9]+)\s+Stake\s+(\d+(?:\.\d+)?)%\s*APY/gi, "Stake $1 $2%/năm")
          .replace(/%\s*(?:APR|APY)/gi, "%/năm")}`
    )
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)\s*\((.+)\)$/i,
      "Đổi $1 → $2 qua $3 ($4)"
    )
    .replace(
      /^Spot\s+([A-Za-z0-9x]+)\s+vs\s+([A-Za-z0-9x/]+)\s+LP(?:\s+Shocks)?$/i,
      "So sánh Spot $1 vs LP $2"
    )
    .replace(
      /^PnL Curve:\s*Spot\s+([A-Za-z0-9x]+)\s+vs\s+([A-Za-z0-9x/]+)\s+LP$/i,
      "Đường cong PnL: Spot $1 vs LP $2"
    )
    .replace(
      /^Head-to-head\s+(\$[\d.,A-Za-z]+):\s*100%\s+Spot\s+([A-Za-z0-9x]+)\s+vs\s+([A-Za-z0-9x/]+)\s+CLMM LP\s*\((.+?),\s*(\d+)d\)$/i,
      "So sánh $1 vào Spot $2 hay LP $3 ($4, $5 ngày)"
    )
    .replace(
      /^Execution Mode\s*\(0=Spot\s+([A-Za-z0-9x]+),\s*1=([A-Za-z0-9x]+)\s+LP\)$/i,
      "Thực thi LP $2 (tắt = Spot $1)"
    )
    .replace(
      /^Execute\s+([A-Za-z0-9x]+)\s+LP\s*\(Off\s*=\s*Spot\s+([A-Za-z0-9x]+)\)$/i,
      "Thực thi LP $1 (tắt = Spot $2)"
    )
    .replace(
      /^Phương án thực thi\s*\(0=Spot\s+([A-Za-z0-9x]+),\s*1=LP\s+([A-Za-z0-9x]+)\)$/i,
      "Thực thi LP $2 (tắt = Spot $1)"
    )
    .replace(
      /^([A-Za-z0-9x]+)\s+price exited\s+([^:]+):\s*LP shifted 100% into one asset and fee accrual paused \(0%\)\.?$/i,
      "Giá $1 ra ngoài khung $2: vị thế LP chuyển 100% sang một tài sản và tạm dừng tích phí (0%)."
    )
    .replace(/^Max Loss\s*(-?\d+%)\s*\(([A-Za-z0-9x]+)\s+LP\)$/i, "Lỗ tối đa $1 (LP $2)")
    .replace(/^Max Loss\s*(-?\d+%)\s*\(([A-Za-z0-9x]+)\)$/i, "Lỗ tối đa $1 ($2)")
    .replace(/^LP vs\s+([A-Za-z0-9x]+)\s+Delta$/i, "Chênh lệch LP vs $1")
    .replace(
      /^Option A:\s*Swap\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)$/i,
      "Phương án A: Đổi $1 → $2 qua $3"
    )
    .replace(
      /^Option B:\s*Swap\s+([A-Za-z0-9x]+)\s+leg for LP via\s+([A-Za-z0-9]+)$/i,
      "Phương án B: Đổi phần $1 nạp LP qua $2"
    )
    .replace(
      /^Option B:\s*Add\s+([A-Za-z0-9x/]+)\s+LP on\s+([A-Za-z0-9\s]+)$/i,
      "Phương án B: Nạp cặp $1 trên $2"
    )
    .replace(
      /^([A-Za-z0-9]+)\s+LP\s*\(([A-Za-z0-9x]+[+/][A-Za-z0-9x]+)\)$/i,
      "LP $1 ($2)"
    )
    .replace(/^([A-Za-z0-9x]+)\s+Spot$/i, "Spot $1")
    .replace(/^Swap USDC → Spot\s+([A-Za-z0-9x]+)$/i, "Mua Spot $1 giữ dài hạn")
    .replace(
      /^Standalone Spot\s+([A-Za-z0-9x]+)\s+allocation synced with your slider$/i,
      "Nhánh Spot $1 độc lập, khớp đúng tỷ trọng thanh trượt"
    )
    .replace(/^Prep Swap USDC →\s*([A-Za-z0-9x]+)\s+for V3 LP$/i, "Đổi phần $1 nạp LP V3")
    .replace(
      /^Converts only the exact V3 LP\s+([A-Za-z0-9x]+)\s+side, keeping\s+([A-Za-z0-9x]+)\s+for LP pairing$/i,
      "Chỉ đổi đúng nửa $1 cần thiết theo khung giá, giữ lại $2 ghép cặp LP"
    )
    .replace(
      /^Open\s+([A-Za-z0-9x/]+)\s+CLMM LP on\s+([A-Za-z0-9]+)$/i,
      "Nạp LP CLMM $1 trên $2"
    )
    .replace(
      /^Capital-conserving multi-branch model\s*\((\$[\d,]+)\):\s*closed-form V3 CLMM math, swapping only the exact\s+([A-Za-z0-9x]+)\s+leg needed for LP\.$/i,
      "Mô hình đa nhánh bảo toàn 100% tổng vốn $1: công thức CLMM V3 chính xác, chỉ swap đúng phần $2 cần thiết cho LP."
    )
    .replace(/^Accrued Collateral LTV\s*\(([A-Za-z0-9]+)\)$/i, "Tỷ lệ LTV sau lãi vay ($1)")
    .replace(
      /^Liquidation triggers when LTV reaches the\s+([A-Za-z0-9]+)\s+liquidation threshold$/i,
      "Thanh lý kích hoạt khi LTV chạm ngưỡng thanh lý của $1"
    )
    .replace(
      /^Net PnL Curve:\s*Composable Chain vs Hold\s+([A-Za-z0-9x]+)$/i,
      "Đường cong Lợi nhuận ròng: Chuỗi liên kết vs Giữ $1"
    )
    .replace(/^Hold\s+([A-Za-z0-9x]+)\s+Only$/i, "Chỉ giữ $1")
    .replace(
      /^Borrowed\s+([A-Za-z0-9x]+)\s+Deployment\s*\(([A-Za-z0-9]+)\s+LP\s*\+\s*PAXG Shield\)$/i,
      "Phân bổ vốn vay $1 (LP $2 + Khiên PAXG)"
    )
    .replace(
      /^Full-Chain Capital Allocation\s*\(([A-Za-z0-9]+)\s+LP\s*\+\s*PAXG Shield\)$/i,
      "Phân bổ vốn toàn chuỗi (LP $1 + Khiên PAXG)"
    )
    .replace(
      /^Borrowed\s+([A-Za-z0-9x]+)\s+Allocation\s*\(PAXG Shield\s*&\s*Reserve\)$/i,
      "Phân bổ vốn vay $1 (Khiên PAXG & Dự phòng)"
    )
    .replace(/^([A-Za-z0-9]+)\s+LP Capital$/i, "Vốn LP $1")
    .replace(/^Residual\s+([A-Za-z0-9x]+)\s+Outside LP$/i, "$1 dự phòng ngoài LP")
    .replace(/^([A-Za-z0-9x]+)\s+Reserve$/i, "$1 dự phòng")
    .replace(
      /^Full-Chain Capital Structure\s*\(([A-Za-z0-9x]+)\s+Collateral\s*&\s*([A-Za-z0-9]+)\s+LP\)$/i,
      "Phân bổ vốn toàn chuỗi ($1 thế chấp & Vốn vay LP $2)"
    )
    .replace(/^Net Unencumbered Collateral\s*\(([A-Za-z0-9]+)\)$/i, "Vốn chủ thế chấp ròng ($1)")
    .replace(
      /^Borrowed\s+([A-Za-z0-9x]+)\s+Deployed\s*\(([A-Za-z0-9]+)\s+LP\)$/i,
      "Vốn vay $1 triển khai ($2 LP)"
    )
    .replace(
      /^([A-Za-z0-9]+)\s+Collateral\s*&\s*Debt Structure$/i,
      "Cơ cấu tài sản thế chấp & Nợ vay $1"
    )
    .replace(/^([A-Za-z0-9]+)\s+Net Equity$/i, "Vốn ròng $1")
    .replace(/^([A-Za-z0-9x]+)\s+Debt\s*\+\s*Interest$/i, "Nợ vay $1 + Lãi")
    .replace(
      /^([A-Za-z0-9x]+)\s+Price Shock Matrix\s*\(([+-]?\d+(?:\.\d+)?)%\s*to\s*([+-]?\d+(?:\.\d+)?)%\)$/i,
      "Bảng sốc giá $1 ($2% đến $3%)"
    )
    .replace(/^vs Hold\s+([A-Za-z0-9x]+)$/i, "vs Giữ $1")
    // Composable DeFi Chain & Borrow Fallback Execution Step titles/subtitles (EN -> VI)
    .replace(
      /^Stake\s+([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)\s+for\s+([A-Za-z0-9x]+)$/i,
      "Stake $1 qua $2 nhận $3"
    )
    .replace(
      /^Earn liquid staking yield on\s+([A-Za-z0-9]+)\s+across your entire\s+([A-Za-z0-9x]+)\s+principal$/i,
      "Tích lũy lợi suất staking thanh khoản trên $1 cho toàn bộ lượng $2 ban đầu"
    )
    .replace(
      /^Earn liquid staking yield on\s+([A-Za-z0-9]+)\s+across your\s+([A-Za-z0-9x]+)\s+leg$/i,
      "Tích lũy lợi suất staking thanh khoản trên $1 cho phần vốn $2"
    )
    .replace(
      /^Collateralize\s+([A-Za-z0-9x]+)\s+on\s+([A-Za-z0-9]+)\s*&\s*Borrow\s+([A-Za-z0-9x]+)$/i,
      "Thế chấp $1 trên $2 vay $3"
    )
    .replace(
      /^Post all staked\s+([A-Za-z0-9x]+)\s+collateral\s*\(from staked\s+([A-Za-z0-9x]+)\)\s*to draw\s+([A-Za-z0-9x]+)\s+per LTV$/i,
      "Thế chấp toàn bộ $1 (từ $2 đã stake) để vay $3 theo tỷ lệ LTV"
    )
    .replace(
      /^Post isolated\s+([A-Za-z0-9x]+)\s+collateral and draw\s+([A-Za-z0-9x]+)\s+per your LTV slider$/i,
      "Thế chấp tách biệt toàn bộ $1 để vay $2 theo tỷ lệ LTV trên thanh trượt"
    )
    .replace(
      /^Allocate defensive shield weight into tokenized gold PAXG to dampen\s+([A-Za-z0-9x]+)\s+drawdowns$/i,
      "Phân bổ phần khiên phòng vệ sang vàng RWA PAXG giảm sụt giảm khi $1 biến động"
    )
    .replace(
      /^Swap\s+([A-Za-z0-9x]+)\s+to\s+([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)$/i,
      "Đổi $1 sang $2 qua $3"
    )
    .replace(
      /^Convert the chosen share of borrowed\s+([A-Za-z0-9x]+)\s+into\s+([A-Za-z0-9x]+)\s+for LP pairing$/i,
      "Hoán đổi phần $1 vay được sang $2 để chuẩn bị ghép cặp nạp LP"
    )
    .replace(
      /^([A-Za-z0-9]+)\s+Collateral Share\s*\(%\)$/i,
      "Tỷ trọng Thế chấp $1 (%)"
    )
    .replace(
      /^Crash\s*-(\d+(?:\.\d+)?)%\s*\(ex-fees\)$/i,
      "Lỗ sập -$1% (chưa phí)"
    )
    .replace(
      /^([A-Za-z0-9]+)\s+Repay Trigger\s*\(%\)$/i,
      "Ngưỡng trả nợ $1 (%)"
    )
    .replace(
      /^Repay\s+([A-Za-z0-9]+)\s+Debt to Lower LTV$/i,
      "Trả nợ $1 hạ LTV"
    )
    .replace(
      /^Triggers if\s+([A-Za-z0-9x]+)\s+drops\s*≥\s*((?:\d+(?:\.\d+)?)|\{\{[^}]+\}\})%$/i,
      "Kích hoạt khi $1 giảm ≥ $2%"
    )
    .replace(
      /^90d Backtest\s*·\s*LP Leg\s*\(([^)]+)\)$/i,
      "Backtest 90 ngày · Nhánh LP ($1)"
    )
    .replace(
      /^Deposit\s+([A-Za-z0-9x/]+)\s+CLMM LP on\s+([A-Za-z0-9]+)$/i,
      "Nạp LP $1 trên $2"
    )
    .replace(
      /^Pair\s+([A-Za-z0-9x]+)\s+and remaining\s+([A-Za-z0-9x]+)\s+into concentrated\s+([A-Za-z0-9]+)\s+liquidity$/i,
      "Ghép cặp $1 và phần $2 còn lại vào pool thanh khoản tập trung $3"
    )
    .replace(
      /^Acquire\s+([A-Za-z0-9x]+)\s+Collateral via Jupiter v6$/i,
      "Mua tài sản thế chấp $1 qua Jupiter v6"
    )
    .replace(
      /^Swap USDC →\s*([A-Za-z0-9x]+)\s+matching your equity slider$/i,
      "Đổi USDC → $1 theo vốn tự có trên thanh trượt"
    )
    .replace(
      /^Collateralize\s+([A-Za-z0-9x]+)\s*&\s*Borrow USDC on Kamino$/i,
      "Thế chấp $1 & vay USDC trên Kamino Lend"
    )
    .replace(
      /^Deposit\s+([A-Za-z0-9x]+)\s+collateral and borrow USDC at selected leverage \((\d+(?:\.\d+)?)% liq\. threshold\)$/i,
      "Nạp $1 thế chấp và vay USDC theo mức đòn bẩy đã chọn (ngưỡng thanh lý $2%)"
    )
    .replace(/^([A-Za-z0-9x/]+)\s+Borrow\s*\+\s*LP\s+Cashflow\s+Lab$/i, "Phòng thí nghiệm Vay & Dòng tiền LP $1")
    .replace(/^([A-Za-z0-9x/]+)\s+DCA\s*&\s*Exit\s+Ladder\s+App$/i, "Bậc thang DCA & Chốt lời $1")
    .replace(
      /^([A-Za-z0-9x/]+)\s+exact V3 CLMM carry, borrow interest, Health Factor & liquidation simulator$/i,
      "Mô phỏng dòng tiền CLMM V3, lãi vay, Health Factor & giá thanh lý $1"
    )
    .replace(
      /^([A-Za-z0-9x/]+)\s+weighted dip-buying ladder vs lump-sum spot breakeven planner$/i,
      "Kế hoạch rải lệnh bắt đáy DCA theo trọng số so với mua 1 lần $1"
    )
    .replace(
      /^Collateral LTV Ratio \((\d+(?:\.\d+)?)% Liq\. Threshold\)$/i,
      "Tỷ lệ LTV thế chấp (Ngưỡng thanh lý $1%)"
    )
    .replace(/^Liquidation Alert \(HF < ([\d.]+)\)$/i, "Cảnh báo thanh lý (HF < $1)")
    .replace(
      /^Collateral Health Factor dropped below ([\d.]+) \(LTV >= (\d+(?:\.\d+)?)%\) under this shock — position gets liquidated\.$/i,
      "Hệ số sức khỏe tài sản thế chấp xuống dưới $1 (LTV ≥ $2%) ở kịch bản sốc này — vị thế sẽ bị thanh lý."
    )
    .replace(/^vs Hold (\d+(?:\.\d+)?)\s+([A-Za-z0-9x]+)$/i, "So với giữ $1 $2")
    .replace(/^Portfolio\s+(\$[\d,.]+):\s*(.+)$/i, "Danh mục $1: $2")
    .replace(/^([A-Za-z0-9x]+)\s+Strategy Model$/i, "Chiến lược $1")
    .replace(/^([A-Z0-9x]+)\s+Pre-Trade Verdict$/i, "Phán quyết nhanh $1")
    .replace(/^([A-Z0-9x]+)\s+Trade Verdict$/i, "Phán quyết $1")
    .replace(/^([A-Z0-9x]+)\s+Price Shock Matrix(.*)$/i, "Ma trận sốc giá $1$2")
    .replace(/^Net PnL vs ([A-Za-z0-9x]+) Price$/i, "PnL ròng theo giá $1")
    .replace(/^([A-Za-z0-9x]+)\s+Value$/i, "Giá trị $1")
    .replace(/^([A-Za-z0-9x]+)\s+Price\s*\((VND|USD|\$)\)$/i, "Giá $1 ($2)")
    .replace(/^Price\s*\((VND|USD|\$)\)$/i, "Giá ($1)")
    .replace(/^([A-Za-z0-9x]+)\s+Price$/i, "Giá $1")
    .replace(/^([A-Za-z0-9x/]+)\s+Spot Share \(%\)$/i, "Tỷ trọng Spot $1 (%)")
    .replace(/^([A-Za-z0-9x/]+)\s+LP Share \(%\)$/i, "Tỷ trọng LP $1 (%)")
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
    .replace(/(\d+\/\d+) passed/g, "Đạt $1")
    .replace(/(\d+) warnings? to note/gi, "$1 lưu ý cần biết")
    .replace(/(\d+) critical risks?/gi, "$1 rủi ro nghiêm trọng")
    .replace(/^Buy\s+([A-Za-z0-9x]+)$/i, "Mua $1")
    .replace(/Live slippage (<?\d+(?:\.\d+)?%)/gi, "Trượt giá thật $1")
    .replace(/Slippage (<?\d+(?:\.\d+)?%)/gi, "Trượt giá $1")
    .replace(/^If\s+(.+)$/i, "Nếu $1")
    .replace(/^When\s+(.+)$/i, "Khi $1")
    .replace(/^Loop\s*(?:×|x)\s*(\d+)$/i, "Lặp ×$1")
    .replace(/^Loop\s+(\d+)\s*(?:times?|cycles?)$/i, "Lặp ×$1")
    .replace(/^Take Profit\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i, "Chốt lời $1 → $2")
    .replace(/^Stop Loss\s+([A-Za-z0-9x]+)\s*→\s*([A-Za-z0-9x]+)$/i, "Cắt lỗ $1 → $2")
    .replace(
      /^Take profit on\s+([A-Za-z0-9x]+)\s+into\s+([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)\s+at target$/i,
      "Chốt lời $1 về $2 qua $3 khi đạt mục tiêu"
    )
    .replace(
      /^Stop loss on\s+([A-Za-z0-9x]+)\s+into\s+([A-Za-z0-9x]+)\s+via\s+([A-Za-z0-9]+)\s+at stop$/i,
      "Cắt lỗ $1 về $2 qua $3 khi chạm ngưỡng"
    )
    .replace(
      /^Swap borrowed\s+([A-Za-z0-9x]+)\s+back to\s+([A-Za-z0-9x]+)\s+for the next loop$/i,
      "Hoán đổi $1 vay sang $2 để lặp lại vòng thế chấp"
    )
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
        ...(widget.secondaryReferenceXLabel
          ? {
              secondaryReferenceXLabel: translateText(
                widget.secondaryReferenceXLabel,
                locale,
              ),
            }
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
    ...(spec.executionEdges
      ? {
          executionEdges: spec.executionEdges.map((edge) => ({
            ...edge,
            ...(edge.label ? { label: translateText(edge.label, locale) } : {}),
            ...(edge.conditionLabel
              ? { conditionLabel: translateText(edge.conditionLabel, locale) }
              : {}),
          })),
        }
      : {}),
  };
}

export const localizeGenUiSpec = localizeGenUiSpecForLocale;
