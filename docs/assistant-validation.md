# DaNeon Assistant · Kiểm chứng ngày 13/12/2026

**Tình huống nên trình diễn** là hỏi giá bán lại trên chính pool đang chọn, rồi mở bằng chứng thị trường. Đừng hứa một tỷ lệ cố định. Trong hai lần hỏi cùng số tiền, chênh lệch báo giá thay đổi đáng kể.

## Demo với dữ liệu thị trường thật

Chrome desktop, ví Demo, bản dựng production chạy trên máy cục bộ. Câu hỏi là `What is the round trip cost for 50 USDC?` trên [Punch/SOL · PumpSwap](https://www.geckoterminal.com/solana/pools/A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq). Máy chủ chỉ được đọc dữ liệu công khai và lấy báo giá. Các câu hỏi này dùng 0 lượt LLM. Mốc giờ trong bảng theo Việt Nam (UTC+7).

| Lúc lấy báo giá | Vốn | Nhận theo chiều mua | USDC bán lại | Chênh lệch so với vốn | Slot mua / bán | CoinGecko Pro |
|---|---:|---:|---:|---:|---|---|
| 08:09:26 | 50 USDC | 20.653,216292 Punch | 49,945095 | −0,109810% | 480818057 / 480818058 | 17/300 giao dịch bị gắn cờ, khối lượng 1h giảm 62,37% |
| 08:14:16–17 | 50 USDC | 20.545,735780 Punch | 49,760801 | −0,478398% | 480819408 / 480819410 | 17/300 giao dịch bị gắn cờ, khối lượng 1h giảm 58,60% |
| 08:14:10 | 200 USDC | 3,486433233 SOL | 199,977940 | −0,011030% | 480819379 / 480819380 | Top 10 chiếm 59,58% trên mint wSOL |

- Đã đối chiếu mint USDC hai đầu, mint trung gian và số nguyên `outAmount` chiều mua bằng `inAmount` chiều bán. Punch dùng mint `NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump`. [Pool SOL/USDC](https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE) dùng mint `So11111111111111111111111111111111111111112`. Tỷ lệ của wSOL không thể suy rộng cho toàn mạng Solana.
- Tỷ lệ bằng `(USDC bán lại / USDC ban đầu − 1) × 100`. Hai báo giá Jupiter độc lập, chưa tính phí mạng, trượt giá lúc khớp hay tác động của giao dịch thứ nhất lên giao dịch thứ hai. Lệnh trong ô Swap và số tiền hỏi trong Assistant độc lập.
- [Khối lượng 1 giờ](../src/lib/market-risk/trading-activity.ts) dùng trung bình 5 giờ liền trước làm mốc. [Mẫu giao dịch](../src/lib/market-risk/tape.ts) có thể trải trên khoảng thời gian khác. Dữ liệu này chưa đủ để kết luận thao túng hoặc rút thanh khoản. Jupiter có thể đi qua pool khác.
- Khi chặn đọc số chữ số thập phân của mint Punch, Assistant báo chưa tính được chi phí thoát. Khi cho đọc thông tin mint công khai, RPC trả 6 chữ số. Một số truy vấn tài khoản lớn nhất bị giới hạn. Nguồn Top 10 ở đây là CoinGecko. [Cách xác minh và trình bày](../src/lib/harness/market-advice.ts).
- Toàn bộ diễn tập ghi nhận 54 yêu cầu CoinGecko Pro kể cả kiểm tra hạn mức. Số yêu cầu không thay thế sao kê. [Giới hạn](../src/lib/coingecko-budget.ts#L32) giữ 30% hạn mức tháng và phần đệm. Đã tắt WebSocket trong diễn tập này để tách riêng chi phí REST. Các tiến trình hay ứng dụng khác có thể dùng chung hạn mức.

## 12 prompt ngoài preset

Sáu câu VI và sáu câu EN, có [tiêu chí chấm và JSON trả về](../src/lib/__tests__/fixtures/assistant-deepseek.json). Kỳ vọng được ghi trước lượt chạy. Gọi trực tiếp bộ dịch sang Strategy IR, cặp đang mở là SOL, tắt thinking. Đây là phép đo một lần trên 12 tình huống, không ước lượng độ chính xác chung.

| Phép đo | Kết quả |
|---|---|
| DeepSeek Flash thật | 12/12 HTTP 200, mỗi câu một request, không retry. Trung vị 622,5 ms, khoảng 582–1.005 ms ở bước dịch. |
| Đối chiếu thủ công các trường đã định trước | 12/12 đúng về vốn, tài sản theo ký hiệu và các điều kiện được chấm. Mint vẫn phải kiểm chứng ở bước lấy dữ liệu. |
| Bộ kiểm tra ý định trước khi sửa | 9/12 bản dịch được chấp nhận. Hai câu trong tập có thể được xử lý cục bộ khi dùng UI. |
| [Chạy lại ngoại tuyến](../src/lib/__tests__/assistant-provider.test.ts) sau khi sửa | 12/12 bản dịch đã ghi được chấp nhận. Đã kiểm tra phân luồng, validation và khớp ràng buộc. Không gọi lại model. |

Tổng 34.993 token đầu vào gồm 30.464 cache hit và 4.529 cache miss, 1.759 token đầu ra. Đơn giá cuối tuần theo [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/) lần lượt là 0,003, 0,15 và 0,60 USD mỗi triệu token. Ước tính 0,001826 USD trong trần 1 USD và 24 request đã duyệt. Hóa đơn chưa được đối soát.

| Ca bị từ chối trước đây | Sau khi sửa |
|---|---|
| 02 · Gửi 875 USDC ở Kamino với APR 5,4%, không vay, không mua SOL | [Kiểm tra đến giá trị trong bảng](../src/lib/__tests__/assistant-fidelity.test.ts#L110) đúng 875 USDC, 35 ngày và APR 5,4%. APR không biểu diễn được sẽ được hỏi lại. |
| 10 · Trên biểu đồ SOL, kiểm tra 85 USD BONK, không mua SOL | [Chỉ tra BONK](../src/lib/__tests__/assistant-market.test.ts#L149). Nếu thiếu dữ liệu, dừng trước báo giá và giữ nguyên bảng. Vẫn từ chối lệnh cấm chung hay điều kiện mâu thuẫn. |
| 12 · Trần lỗ 78 USD đặt trước vốn 1.560 USD | [Tách vốn và giới hạn](../src/lib/harness/intent.ts#L16), giữ 36 ngày và cú sốc −30%. Kiểm tra thêm −45% để tránh tự áp mặc định. Đây là giới hạn trong mô hình. |

Việc qua bước dịch không chứng minh cả 12 bảng đều có đủ dữ liệu thị trường, khớp mint hoặc có thể giao dịch. Ngôn ngữ phủ định lồng nhau và kế hoạch nhiều điều kiện vẫn cần được kiểm tra độc lập.

## Kiểm thử giao diện cục bộ

Chrome headless 1440 × 900 và giả lập cảm ứng 390 × 844. Dùng pool kiểm thử SOL giá 100 USD để lặp lại các con số, tắt model và dịch vụ ngoài. Không dùng các số dưới đây làm bằng chứng thị trường.

1. Tạo kế hoạch 10 SOL qua Jito, vay Kamino LTV 25%, LP Orca ±10% trong 60 ngày. [HF](../src/lib/strategy-ir/legs/borrow.ts#L324) phải là 3,19 trên cả thanh đo lẫn bảng kịch bản.
2. Đặt 8 SOL và LTV 22%, đổi EN sang VI rồi yêu cầu giảm LTV còn 20%. HF phải là 3,99. Thử SOL −40% cho HF 2,40, nợ 162,10 USD và vốn ròng 421,99 USD. Thanh trượt cú sốc vẫn ở 0%.
3. Hỏi lý do chọn biên, đổi Orca sang Raydium, giữ lại 20% vốn, hoàn tác. Tạo bảng chỉ stake 4 SOL. Chuyển qua lại và yêu cầu giải thích. Bảng 8 SOL phải còn LTV 20%, bảng 4 SOL không có nợ.
4. Khi ngăn chat đóng, kiểm tra cạnh trái vùng làm việc vẫn ở 0 px và nút chỉnh thông số nằm trọn màn hình. Đo chiều rộng tài liệu riêng lẻ từng bỏ sót độ lệch 264 px. [Tự cuộn](../src/components/workbench/right/RightAiChatPane.tsx#L585) giờ chỉ áp dụng trong danh sách tin nhắn. Sau sửa, khung nằm tại 0 px ở cả 10 lượt trên màn hình giả lập. Đã mở Đặt lệnh rồi quay lại đúng bảng, không bấm mua.

Tổng cộng 623 test trong 63 file đã qua, bao gồm 107 test tập trung vào Assistant, nến và ngân sách. TypeScript, ESLint trên các file thay đổi và bản dựng production cục bộ đều qua. Để chạy lại bộ kiểm thử logic ngoại tuyến, dùng `pnpm exec vitest run src/lib/__tests__/assistant-`. Các bước Chrome và truy vấn thị trường là kiểm chứng riêng. Không kết nối ví, ký, gửi lệnh, thử thiết bị vật lý hay triển khai production.
