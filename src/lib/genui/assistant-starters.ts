export const chainPrompt = {
  vi: "Tôi có 100 SOL muốn chạy chuỗi 4 bước liên kết: Bước 1 stake 100 SOL qua Jito nhận jitoSOL (giả định APY 7%), Bước 2 thế chấp toàn bộ jitoSOL trên Kamino vay USDC ở LTV 40% (giả định APR vay 8%), Bước 3 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 4 ghép cặp SOL và phần USDC còn lại nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày và bảng sốc giá SOL -30% đến +40%.",
  en: "Run a linked 4-step chain with 100 SOL: Step 1 stake 100 SOL via Jito for jitoSOL (assume 7% APY), Step 2 collateralize jitoSOL on Kamino to borrow USDC at 40% LTV (assume 8% borrow APR), Step 3 swap 50% of borrowed USDC to SOL via Jupiter, Step 4 pair SOL with the remaining USDC into Orca ±15% CLMM LP for 30 days. Compute Kamino liquidation price, 30d net PnL, and SOL shock table -30% to +40%.",
};

export const budgetPrompt = {
  vi: "Tôi có $3,000 muốn kiếm dòng tiền 30 ngày trên Solana nhưng không muốn lỗ quá $300 nếu thị trường sập — tự quét các pool Crypto + RWA (PAXG / NVDAx) từ CoinGecko đề xuất 3 phương án giúp tôi",
  en: "I have $3,000 for 30-day cashflow on Solana with a $300 max loss budget on a crash — scan trusted Crypto + RWA (PAXG / NVDAx) pools from CoinGecko and propose 3 strategy options",
};

export function walletAuditPrompt(address: string | null | undefined, locale: "vi" | "en") {
  const walletAddress = address || "toly.sol";
  return locale === "vi"
    ? `Kiểm toán & tái cân bằng ví ${walletAddress}: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với PAXG + USDC`
    : `Audit and rebalance ${walletAddress}: check Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG + USDC`;
}

/** Static, advisory questions only. Clicking one still goes through the planner. */
export function followUpQuestions(ir: Record<string, unknown>, vi: boolean) {
  if (ir.maxLossUsd) return [];
  if (ir.wantsBacktest90d) return vi
    ? ["Vì sao LP thua HODL?", "Vì sao backtest khác thực tế?"]
    : ["Why can LP trail HODL?", "Why can a backtest differ from live results?"];
  if (ir.mode === "token-audit") return vi
    ? ["Bán lại ngay mất bao nhiêu?", "Token này có rủi ro lừa đảo không?"]
    : ["What is the exit cost?", "Is this token a scam?"];
  if (ir.mode !== "strategy") return [];
  return [
    vi ? "Nếu giá giảm 40% thì sao?" : "What if price drops 40%?",
    ir.leverageAllowed ? (vi ? "Vì sao có thể bị thanh lý?" : "Why could I be liquidated?")
      : (vi ? "Giải thích đơn giản hơn" : "Explain in simple terms"),
  ];
}
