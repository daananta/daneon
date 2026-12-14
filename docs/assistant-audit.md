# DaNeon Assistant · Kiểm toán và kiểm chứng ngày 12/12/2026

> [Kiểm chứng bổ sung ngày 13/12/2026](assistant-validation.md) gồm 12 phản hồi DeepSeek thật, kiểm tra Chrome và báo giá hai chiều. Kết quả dưới đây phản ánh lượt kiểm toán ngày 12/12.

**Có thể diễn tập luồng phân tích và chỉnh chiến lược trong Demo. Chưa đủ bằng chứng để tuyên bố hiểu mọi prompt hoặc bảo đảm một giao dịch thật.** Lỗi chính trước đây là một kế hoạch đúng công thức vẫn có thể sai vốn, sai token hoặc thêm nợ mà người dùng cấm.

Phạm vi là worktree `main` dựa trên `7b309e1`, có sẵn 187 dòng trạng thái Git khi bắt đầu. Số dòng **trước** chỉ bản sao worktree đầu lượt, có cả thay đổi chưa commit. Các liên kết **sau** trỏ đến mã hiện hành. Đánh giá này chỉ dành cho Assistant và harness. Không dùng khóa trả phí, gửi giao dịch, commit hoặc triển khai.

## 1. Điểm trước và sau

Điểm đánh giá kỹ thuật cho kịch bản Demo có kiểm soát. Mỗi mục có trọng số bằng nhau. Điểm không biểu thị tỷ lệ chính xác của model.

| Tiêu chí | Trước | Sau | Căn cứ |
|---|---:|---:|---|
| Ý định, vốn và điều cấm | 3 | 8 | Đã tái hiện thêm nợ, thay vốn và thay token. Có đối chiếu ràng buộc độc lập với bản dịch, vẫn phụ thuộc cú pháp VI/EN. |
| Ngữ cảnh và phạm vi sửa | 3 | 8 | Lượt 2–7 từng mất ngữ cảnh. Hai chuỗi VI/EN đạt qua HTTP, lịch sử sửa nằm trong bộ nhớ từng tiến trình. |
| Dữ liệu và giải thích rủi ro | 5 | 7 | Câu trả lời có thể dùng dữ liệu pool, holder, RPC, hai báo giá và kết quả mô phỏng. Chưa đo chất lượng khi dịch vụ thật chập chờn. |
| Kiểm chứng, UX và vận hành | 7 | 7 | Compiler, kiểm tra biên và giới hạn request đã có. Thêm kiểm tra lỗi model và lượt trả về muộn. Chưa xác minh hết giao diện sau khi gửi hay tải nhiều replica. |
| **Trung bình** | **4,5/10** | **7,5/10** | Mức sẵn sàng cho diễn tập, chưa phải kết quả chấm chính thức. |

## 2. Giả thuyết và luồng thực tế

**Xác nhận** cả ba lỗi được nêu. Không có key vẫn sinh nợ 40% LTV khi bị cấm. Model giả lập có thể trả IR 100 SOL thay cho 1 SOL mà toán vẫn đạt. Hàm sửa bằng model từng nhận cả spec và cho đổi LTV 25% thành 65% khi chỉ yêu cầu đổi nhãn.

**Cần thu hẹp kết luận** về nhãn Verified và session. [AST guard](../src/lib/strategy-ir/ast-guard.ts#L182) kiểm tra schema, cạnh, miền công thức, giá trị hữu hạn, IL và widget. Trong bản trước, [renderer](../src/components/genui/DynamicGenUiRenderer.tsx#L2535) và `src/components/workbench/right/RightAiChatPane.tsx:1578–1582` đã ẩn badge khi không có cảnh báo. Không có bằng chứng mọi lượt đều hiện dấu xanh. Đường đổi tên cục bộ có thể xử lý xong trước khi gọi model. Phép thử 25% → 65% nhắm trực tiếp vào hàm xử lý phản hồi model. Đã có [phân vùng session và giới hạn số phiên](../src/lib/__tests__/architecture-hardening.test.ts#L72), nhưng việc ghi nhận một phép tính không tự giúp lượt sau chọn đúng bảng.

**Chưa đủ bằng chứng** về tỷ lệ model thật dịch sai, chi phí thực, tốc độ qua mạng, khả năng chống mọi dạng prompt injection hay hiệu quả tài chính thực tế. Không suy diễn sự cố ký ví từ lỗi tạo bảng.

| Chặng | Đường chạy sau thay đổi |
|---|---|
| UI | [RightAiChatPane.tsx](../src/components/workbench/right/RightAiChatPane.tsx#L644) xử lý slash, lệnh nhanh và một số sửa hiển thị cục bộ. [planner-context.ts](../src/lib/genui/planner-context.ts#L5) chọn bảng hoặc bảng gốc của tab thực thi. Chỉ gửi nội dung đầy đủ của bảng được chọn cùng cấu trúc các tab còn lại. [Request dòng 867–901](../src/components/workbench/right/RightAiChatPane.tsx#L867) vẫn có thể mang địa chỉ ví và danh mục Demo đến máy chủ DaNeon. |
| HTTP | [whiteboard-plan/route.ts](../src/app/api/whiteboard-plan/route.ts#L399) giới hạn 24 lượt/phút theo IP, 2.000 ký tự, 256 KiB, 50 giây. [Dòng 501–587](../src/app/api/whiteboard-plan/route.ts#L501) kiểm tra phiên, graph, địa chỉ, pin và phát trace/result qua NDJSON. Có đường trả JSON thường. |
| Định tuyến và model | [agent-genui.ts](../src/lib/agent-genui.ts#L188) đọc cấu hình OpenAI-compatible, mặc định DeepSeek khi có key. [Dòng 309–401](../src/lib/agent-genui.ts#L309) phân loại câu hỏi, thay đổi, lệnh và mẫu. Khi cần dịch, [system prompt](../src/lib/strategy-ir/prompt.ts#L1) cùng [dữ liệu có cấu trúc](../src/lib/strategy-ir/llm-translator.ts#L176) giới hạn đầu vào. Model không chọn URL hay trực tiếp sinh công thức. |
| Nguồn dữ liệu | [evidence-fetcher.ts](../src/lib/strategy-ir/evidence-fetcher.ts#L37) xác định tài sản, cặp replay và công cụ cần gọi theo IR. [market-advice.ts](../src/lib/harness/market-advice.ts#L39) xử lý câu hỏi riêng về giá, holder, thanh khoản, RPC, chi phí thoát và OHLCV. [evaluateMarket](../src/lib/market-risk/evaluate.ts#L35) tính cảnh báo theo danh tính và tuổi dữ liệu. |
| Biên dịch | [Validator](../src/lib/strategy-ir/validator.ts#L54) chuẩn hóa IR. [Compiler](../src/lib/strategy-ir/compiler.ts#L283) chạy Economic Guard, [lowering](../src/lib/strategy-ir/lowering.ts#L65) dựng luồng tài sản và nơi giữ tài sản. [Dòng 339–345](../src/lib/strategy-ir/compiler.ts#L339) chụp nguồn, kiểm tra AST, tạo [tóm tắt từ phép tính](../src/lib/strategy-ir/summary-builder.ts#L54). Nhánh ngân sách lỗ có compiler riêng tại [dòng 73](../src/lib/strategy-ir/compiler.ts#L73). |
| Sửa và đồng bộ | [GenUiPanel.tsx](../src/panels/genui/GenUiPanel.tsx#L705) chuyển sửa bước thực thi của mô phỏng mới về planner. [strategy-context.ts](../src/lib/harness/strategy-context.ts#L65) đọc slider đã tính, biên dịch lại hoặc hoàn tác. [recompile.ts](../src/lib/strategy-ir/recompile.ts#L96) giữ ID khi đổi ngôn ngữ. [Workbench](../src/components/workbench/DaNeonWorkbench.tsx#L2066) cập nhật đúng node, giữ cạnh và các tab khác. |
| Quyền thực thi | Chat trả lời, mở hoặc sửa mô phỏng. [ExecutionFlowPanel.tsx](../src/panels/execution/ExecutionFlowPanel.tsx#L7331) đọc bảng liên kết. [execution-policy.ts](../src/lib/execution-policy.ts#L3) chỉ cho phép luồng ký Mainnet ở Terminal với Jupiter. Không thay đổi quyền ký, hạch toán Demo hay chính sách dự phòng credit. |

## 3. Phát hiện và cách tái hiện

P0 là lỗi có thể khiến trader dựa vào kết quả sai đáng kể. Các ca P0 nêu dưới đã có kiểm thử hồi quy trong phạm vi mô tả.

| Mức | Vị trí trước, thao tác và hậu quả | Cách xử lý và kiểm tra sau |
|---|---|---|
| P0 | `src/lib/strategy-ir/starter-fallback.ts:271–289,344–360`. Tắt key, mở SOL, ghi “Tôi có 10 SOL, chỉ stake Jito. Không vay Kamino, không LP Orca.” Sự xuất hiện của ba tên kích hoạt preset đòn bẩy. PUNCH ngoài danh sách lại thành SOL. | [Tách điều cấm và tài sản](../src/lib/harness/intent.ts#L58), [kiểm tra độc lập](../src/lib/harness/intent-check.ts#L6), [mẫu có điều kiện](../src/lib/strategy-ir/starter-fallback.ts#L244). [Test VI/EN](../src/lib/__tests__/assistant-fidelity.test.ts#L40). |
| P0 | `src/lib/strategy-ir/llm-translator.ts:200–225` và `src/lib/strategy-ir/validator.ts:83–89`. Cho model trả 100 SOL, vay 40% LTV trong khi yêu cầu 1 SOL và cấm nợ. Cờ leverage do chính IR đặt vẫn hợp lệ. | [Chặn trước khi lấy bằng chứng cho IR](../src/lib/strategy-ir/llm-translator.ts#L218). [Test ép đi qua provider](../src/lib/__tests__/assistant-fidelity.test.ts#L109) lần lượt nhận `intent_capital` và `intent_borrow`, giữ nguyên graph. |
| P0 | `src/lib/strategy-ir/llm-translator.ts:255–296` và `src/lib/agent-genui.ts:214–220`. Ghim slider vốn, trả cả spec đã đổi LTV lên 65%. Pin mất đích có thể chọn bảng khác. | [Chỉ nhận một chuỗi rút gọn](../src/lib/strategy-ir/llm-translator.ts#L255) cho nhãn đúng đích. [Test dòng 158–185](../src/lib/__tests__/assistant-fidelity.test.ts#L158) so sánh cả IR, công thức, steps và nhãn sau đổi locale. |
| P0 | `src/lib/genui/tools.ts:167–181,683`. Đảo thứ tự hai mint cùng tên PUNCH thì kết quả đổi A → B. Lệnh 2,50 USD bị nâng lên 50 USD. | [Dừng khi nhiều mint hợp lệ](../src/lib/genui/tools.ts#L175), [kiểm tra số đơn vị nhỏ nhất](../src/lib/genui/tools.ts#L678), [test đảo thứ tự, sai một đơn vị, báo giá cũ](../src/lib/__tests__/assistant-market.test.ts#L69). |
| P1 | `src/components/workbench/right/RightAiChatPane.tsx:891–970`, `src/app/api/whiteboard-plan/route.ts:390`, `src/lib/strategy-ir/llm-translator.ts:181–182`. UI lấy 6 lượt, API nhận tối đa 8, translator chỉ dùng 2 đoạn × 180 ký tự. Gửi chuỗi ở mục 5 làm phát sinh năm bảng SOL 2.000 USD. | [Trạng thái theo phiên và phiên bản](../src/lib/harness/strategy-context.ts#L14), [từ chối kết quả muộn](../src/components/workbench/right/RightAiChatPane.tsx#L1172), [test đổi slider và locale](../src/lib/__tests__/assistant-conversation.test.ts#L96). |
| P1 | `src/lib/genui/element-patch.ts:499,890–918`. Đổi nhãn làm mất nguồn IR. Đổi chữ Orca thành Raydium có thể giữ liên kết cũ. | [Lưu nhãn và hàng kịch bản](../src/lib/genui/element-patch.ts#L484), [đổi DEX bằng IR](../src/lib/harness/strategy-context.ts#L151). Test xác nhận bước LP mang link Raydium và không giữ địa chỉ pool cũ. |
| P1 | `src/lib/agent-genui.ts:111–139,350–388`. Yêu cầu audit ví lạ có thể dùng ví đang kết nối hoặc ví mẫu. Lỗi provider có thể sinh kế hoạch mặc định. | [Kiểm tra ví đích](../src/lib/agent-genui.ts#L117) và [hỏi lại](../src/lib/agent-genui.ts#L382). [Test mất provider](../src/lib/__tests__/assistant-fidelity.test.ts#L151) và [ví không có dữ liệu](../src/lib/__tests__/assistant-fidelity.test.ts#L210). |
| P1 | Khi kiểm tra bản sửa trung gian, “Is punch a scam?” tra SOL, “What if bonk falls 30%?” tính PnL của SOL. `src/lib/strategy-ir/starter-fallback.ts:68–77` trước đây hiểu “borrow APR 12%” thành 8%. | [Nhận diện ticker chữ thường và lãi suất](../src/lib/harness/intent.ts#L58), [so với slider thực tế](../src/lib/agent-genui.ts#L612). [Test thị trường](../src/lib/__tests__/assistant-market.test.ts#L162) và [test APY/APR](../src/lib/__tests__/assistant-fidelity.test.ts#L219) đều từng đỏ trước khi sửa. |
| P2 | `src/lib/strategy-ir/llm-translator.ts:54–68`. Dùng provider khác vẫn ra giá theo một đơn giá cố định. | [Giá theo cấu hình](../src/lib/strategy-ir/llm-translator.ts#L51). Thiếu bảng giá thì ẩn ước tính USD. |
| P2 | [session-store.ts](../src/lib/harness/session-store.ts#L53) và [rate-limit.ts](../src/lib/rate-limit.ts#L334). Restart làm mất phiên. Thiếu IP đáng tin cậy thì các khách dùng chung bucket. | Đã thấy cảnh báo khi build độc lập. Giữ mô hình một tiến trình cho Demo. Chưa thêm kho phiên phân tán hoặc thay đổi chính sách proxy. |

## 4. Quyết định kỹ thuật và trải nghiệm trader

- **Tách câu hỏi khỏi thao tác.** [Bộ định tuyến](../src/lib/harness/advice.ts#L10) trả `reply` cho kiến thức, phân tích, cảnh báo và yêu cầu ký. Hỏi “vì sao” chỉ giải thích điều mô hình đã giả định. Hỏi về thanh lý có thể đọc LTV và HF. Khi có dữ liệu replay, câu hỏi LP/HODL dùng giá trị cuối kỳ và chênh lệch. [Câu hỏi gợi ý](../src/lib/genui/assistant-starters.ts#L19) tùy bảng.
- **Ghi nhớ có giới hạn.** [Mỗi phiên tối đa 6 bản mô phỏng](../src/lib/harness/strategy-context.ts#L19), quá 30 phút không hoạt động thì hết hạn. Tiến trình giữ tối đa 200 phiên, 8 phiên mỗi phạm vi khách. [Một câu làm rõ](../src/lib/agent-genui.ts#L199) về vốn hoặc cỡ lệnh có hiệu lực 120 giây, cùng biểu đồ. Lịch sử hiển thị dùng [sessionStorage](../src/components/workbench/right/RightAiChatPane.tsx#L435). Các mục localStorage cũ vẫn ở trình duyệt.
- **Phân biệt mô phỏng và dữ liệu mới.** Câu hỏi giả định lấy giá và công thức từ bản lưu server, dùng slider hiện tại. [Kịch bản −40%](../src/lib/harness/advice.ts#L103) tạm mở biên tính nếu slider chỉ xuống −30%. Câu hỏi thoát lệnh cần hai báo giá Jupiter khớp mint, khối lượng và tuổi dưới 30 giây. [roundTrip](../src/lib/swap-intent.ts#L61) dùng lượng nhận dự kiến làm đầu vào chiều về. Kết quả chưa gồm phí mạng và không bảo đảm giá khớp. [Tài liệu báo giá Jupiter](https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis).
- **Kiểm soát đầu vào.** Rủi ro chính là phản hồi model hoặc dữ liệu client làm đổi số vốn, giá và đích chỉnh sửa. Không chuyển tiếp hội thoại cũ hay mô tả pool tự do sang model. Mã phiên bản ngẫu nhiên gắn với session, kiểm tra mint và pool, đối chiếu giới hạn slider. Chặn sửa khi thiếu phiên bản hoặc chọn nhầm tab. Đây là cơ chế bảo vệ tư vấn, cũng cần các kiểm tra giao dịch riêng ở Terminal.
- **Chi phí và lỗi.** Đường cục bộ dùng 0 lần gọi LLM. [Bản dịch](../src/lib/strategy-ir/llm-translator.ts#L196) tối đa 2 lần × 1.400 token đầu ra, retry một lần khi JSON hoặc schema hỏng. Timeout 18 giây/lần, dừng khi 429 hoặc hết giờ. Chỉ rút gọn nhãn mới có thể dùng 1 lần × 80 token. Có số lần gọi, usage nếu provider trả về, lý do fallback và trạng thái từng công cụ. Không thêm dependency hoặc migration. Nếu cần quay lại bản cũ, các bản mô phỏng trong RAM sẽ mất sau restart. Không cần chuyển đổi dữ liệu ví. Có thể để trống cả hai key LLM để giữ đường cục bộ.

## 5. Kiểm chứng trước và sau

Bản trước được chạy qua `runAgentGenUi` trong bản sao độc lập. Không có key, cache chỉ có SOL/USDC giá giả lập 100 USD và các truy vấn ngoài trả 503. Hai phép thử riêng thay phản hồi model có chủ đích. Các kết quả sau dùng test hồi quy có assertion.

| Đầu vào rút gọn | Trước | Sau |
|---|---|---|
| 10 SOL chỉ stake Jito, cấm Kamino/Orca | Vay 40% và LP | Một bước stake, không vay |
| Chia đều 500 USDC vào SOL/BONK | 100% SOL | 50/50 khi đủ hai giá, thiếu BONK thì dừng |
| Mua 100 USDC PUNCH khi mở SOL | Spot SOL | Tìm PUNCH, thiếu giá, mint mơ hồ hoặc thiếu RPC thì dừng |
| Chỉ phân tích | Tạo bảng 2.000 USD | Hỏi nội dung cần phân tích |
| Lỗ tối đa 100 USD, không vay | Vào preset vốn 3.000 USD, thiếu PAXG | Giữ con số lỗ, hỏi tổng vốn |
| Dự phòng 30% USDC, chưa chọn bảng | Tạo bảng 2.000 USD | Yêu cầu chọn bảng |
| Chỉ có 0,05 SOL | Tạo bảng 2.000 USD | Hỏi mục tiêu, lượt tiếp theo có thể dùng đúng 0,05 SOL |
| Không muốn dùng Orca | Tìm giá token ORCA | Hỏi bỏ bước hay thay giao thức |

**Hai cuộc hội thoại qua HTTP trên bản build production cục bộ.** Server test dùng pool giả lập, không có key, chặn yêu cầu dữ liệu ngoài. Mỗi lượt có kết quả NDJSON, không gọi LLM. Thời gian từ gửi đến nhận xong phản hồi là số đo từng lượt, chưa gồm thời gian render. Lần tiếng Anh chạy sau khi cache đã ấm.

| Lượt tiếng Việt | Kết quả kiểm tra | VI / EN (ms) |
|---|---|---:|
| 1. 10 SOL, Jito → Kamino 25% LTV → LP Orca ±10%, 60 ngày | Tạo mô phỏng | 506 / 59 |
| 2. Chỉ giảm LTV xuống 20% | Đúng một tham số thay đổi | 44 / 38 |
| 3. Nếu SOL giảm 40% | Vốn ròng 527,48 USD, PnL −472,52 USD, nợ 202,63 USD, HF 2,40. Slider giữ nguyên. | 40 / 37 |
| 4. Tại sao chọn khoảng này | Nêu ±10% và đánh đổi, không tuyên bố tối ưu | 4 / 3 |
| 5. Đổi sang Raydium | Giữ APR giả định, báo chưa xác nhận pool đích | 38 / 36 |
| 6. Dự phòng 20% | 80% vốn cho nhánh stake, 20% USDC dự phòng | 44 / 40 |
| 7. Quay lại phương án trước | Khôi phục trạng thái lượt 5, không thêm tab | 37 / 34 |

**Ví dụ dữ liệu đã ghi.** Trong [fixture PUNCH ngày 12/12 lúc 11:51:33 UTC](../src/lib/__tests__/fixtures/punch-market.json#L251), 200 USDC cho lượng ra dự kiến 75.226.830.981 đơn vị nhỏ nhất. Đưa đúng lượng này vào chiều bán thu được 198,808752 USDC, chênh −1,191248 USDC, khoảng −0,60%. [Test](../src/lib/__tests__/assistant-market.test.ts#L52) đồng thời yêu cầu câu trả lời nêu 3 giao dịch bị gắn cờ, volume 1h giảm 54,75% so với trung bình 5 giờ trước và top 10 giữ 16,76%. Các cảnh báo áp dụng cho pool tham chiếu. Tuyến Jupiter có thể khác. Fixture tái dựng trường hiển thị, không phải báo giá hiện tại. [Test nến tổng hợp](../src/lib/__tests__/assistant-market.test.ts#L147) kiểm tra drawdown từ 120 xuống 90 là 25% và từ chối nến được đánh dấu cũ.

| Cách chạy | Kết quả và giới hạn |
|---|---|
| `pnpm exec vitest run src/lib/__tests__/assistant-` | 47/47 qua, 3 file. [Intent và provider giả lập](../src/lib/__tests__/assistant-fidelity.test.ts#L40), [API JSON/NDJSON](../src/lib/__tests__/assistant-conversation.test.ts#L50), [thị trường](../src/lib/__tests__/assistant-market.test.ts#L52). Bốn starter × hai ngôn ngữ kiểm tra routing và IR. |
| `pnpm exec vitest run` | 589/589 qua trong 62 file, gồm 47 ca trên. |
| `pnpm exec tsc --noEmit --incremental false`, ESLint trên các file nguồn sửa trong lượt, `git diff --check` | Đạt. Không suy ra toàn bộ repo sạch lint. |
| `pnpm build` trên bản sao không có .env, rồi gọi `POST /api/whiteboard-plan` qua loopback | Build đạt, hai chuỗi 7/7. Cảnh báo bigint dùng JS và bucket IP dùng chung. Vitest báo cảnh báo tương thích cấu hình Vite tương lai. |

## 6. Giới hạn, đánh đổi và ngân sách

- [Chính sách chọn công cụ](../src/lib/strategy-ir/assets.ts#L214) chỉ yêu cầu báo giá Jupiter và kiểm tra mint RPC cho `token-audit` trong pipeline IR. Các câu hỏi chi phí thoát và rủi ro đi riêng qua [market-advice.ts](../src/lib/harness/market-advice.ts#L83). Tạo danh mục nhiều token chưa kiểm tra khả năng thoát từng token. Giá pool trong [cache metadata](../src/lib/genui/tools.ts#L63) có thể tồn tại 90 giây. Vì vậy không dùng số dư mô phỏng hoặc giá tham chiếu làm căn cứ ký.
- Parser dựa vào cấu trúc VI/EN. Phủ định lồng nhau, ticker trùng từ thông thường, nhiều thay đổi cùng lúc, DCA và trigger phức tạp chưa được kiểm chứng rộng. Mỗi lượt chỉnh hỗ trợ một thay đổi có thể biểu diễn. [Tùy chỉnh giao diện cũ](../src/lib/genui/element-patch.ts#L496) ngoài nhãn input và hàng kịch bản có thể mất nguồn IR. Bảng đó có thể cần tạo lại để tiếp tục chỉnh qua chat.
- Mẫu câu hỏi có thể trả lời ngắn và hỏi lại nhiều. Chưa có đánh giá mù bằng LLM thật. Cả hai chuỗi HTTP kiểm chứng đường cục bộ. Provider giả chỉ chứng minh cách harness xử lý đầu ra đã biết. Test hai lần dịch giả báo 500 token tổng và 60 token cache là **số giả lập**, không dùng dự báo hóa đơn.
- Test có phiên song song, hết phiên, đổi tab, giá client bị thay và hủy request. Chưa thử tải đồng thời lớn hoặc tranh chấp nhiều request ghi cùng một phiên. Hủy planner dừng nhận kết quả, một số truy vấn thị trường đã phát có thể tiếp tục đến timeout riêng. Phân vùng theo IP và ID ngẫu nhiên không xác thực người dùng hay quyền sở hữu ví.
- Kiểm tra trình duyệt thấy starter, chuyển VI và trạng thái đang lấy dữ liệu sau khi gửi. Công cụ trình duyệt mất kết nối sau đó. Chưa xác nhận trực quan kết quả cuối trên desktop và mobile. Các request HTTP không thay thế kiểm tra tương tác UI.
- **Đề xuất tại thời điểm kiểm toán ngày 12/12**. Dùng 12 prompt mới ngoài preset, 6 VI và 6 EN, tối đa 24 request, tối đa 33.600 token đầu ra theo tham số request. Đề xuất trần chi **1 USD** cho lượt thử, chỉ chạy nếu kiểm tra đơn giá, trần token đầu vào và giới hạn chi cho phép giữ dưới mức này. Đo sai vốn, sai mint, vi phạm điều cấm, tỷ lệ hỏi lại, thời gian phản hồi và usage. Dùng fixture cho dữ liệu thị trường. Đã chạy sau khi được duyệt. [Xem chi phí ước tính và giới hạn của phép thử](assistant-validation.md).

## 7. Quyết định trình diễn

**Ưu tiên trình diễn một quyết định có căn cứ.** Chọn pool thật, hỏi chi phí bán lại 200 USDC, chỉ rõ mint và cảnh báo do dữ liệu CoinGecko thực sự trả về. Nếu không đủ báo giá, để giám khảo thấy trạng thái chưa tính được. Sau đó mở chuỗi 10 SOL, hạ LTV, thử SOL −40% và hoàn tác. [Kịch bản tiếng Anh](../README.md#try-a-follow-up-in-demo). Không đưa số liệu fixture lên màn hình dưới dạng dữ liệu live.

**Điều kiện trước buổi thi** là diễn tập lại màn hình từ đầu đến cuối với cấu hình dự thi, kiểm tra mạng và đúng phạm vi tính credit. Nếu cần nhiều replica, cân nhắc phiên dùng chung hoặc định tuyến theo phiên. Nâng cấp này tăng chi phí và độ phức tạp vận hành.

**Bài học từ lần kiểm tra** là lưu từng lỗi thành ca hồi quy theo chuỗi prompt → IR → giá trị thực tế → phần graph thay đổi. Kiểm tra cú pháp và AST riêng lẻ đã bỏ sót sai lệch giữa các tầng. Có thể chạy bộ test offline này trong CI mà không cung cấp khóa.

