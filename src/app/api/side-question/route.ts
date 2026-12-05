import { NextRequest, NextResponse } from "next/server";

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

interface ExtractedContext {
  symbol: string | null;
  poolName: string | null;
  dexName: string | null;
  nodeTitle: string | null;
  nodeKind: string | null;
  capitalUsd: number | null;
  spotPrice: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  rangeMinPct: number | null;
  rangeMaxPct: number | null;
  estFeeApr: number | null;
  ilAtMinPct: number | null;
  ilAtMaxPct: number | null;
  probStayInRangePct: number | null;
  probTouchLowerPct: number | null;
  probTouchUpperPct: number | null;
  var95Pct: number | null;
  cvar95Pct: number | null;
  maxDrawdownPct: number | null;
  sharpeRatio: number | null;
  riskScore: number | null;
  verdict: string | null;
  tokenProgram: string | null;
  permanentDelegate: string | null;
  transferFeeBps: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  top10Pct: number | null;
  jupiterImpactPct: number | null;
  singlePoolImpactPct: number | null;
  shockPct: number | null;
  hedgeShiftPct: number | null;
  goldWeightPct: number | null;
  usdcWeightPct: number | null;
}

function detectLanguage(text: string): "vi" | "en" {
  // Vietnamese Unicode diacritics
  if (
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
      text
    )
  ) {
    return "vi";
  }
  // Unaccented common Vietnamese phrases
  if (
    /\b(la gi|tai sao|nhu the nao|rui ro|truot gia|khung gia|ca map|giai thich|so sanh|co nen|bao nhieu|phan tich)\b/i.test(
      text
    )
  ) {
    return "vi";
  }
  return "en";
}

function flattenObject(
  input: unknown,
  out: Record<string, unknown>,
  depth = 0
): void {
  if (!input || typeof input !== "object" || depth > 4) return;
  if (Array.isArray(input)) return;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const keyLower = k.toLowerCase();
    if (v !== null && v !== undefined && typeof v !== "object") {
      if (!(keyLower in out)) {
        out[keyLower] = v;
      }
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenObject(v, out, depth + 1);
    }
  }
}

function pickNum(flat: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const val = flat[k.toLowerCase()];
    if (val === null || val === undefined || val === "") continue;
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pickStr(flat: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const val = flat[k.toLowerCase()];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return null;
}

function extractContextMetrics(
  context?: Record<string, unknown>
): ExtractedContext {
  const flat: Record<string, unknown> = {};
  flattenObject(context, flat);

  return {
    symbol: pickStr(flat, ["baseSymbol", "symbol"]),
    poolName: pickStr(flat, ["poolName", "name"]),
    dexName: pickStr(flat, ["dexName", "dex"]),
    nodeTitle: pickStr(flat, ["title", "nodeTitle"]),
    nodeKind: pickStr(flat, ["kind", "nodeKind"]),
    capitalUsd: pickNum(flat, ["capitalUsd", "amountUsd", "orderSizeUsd"]),
    spotPrice: pickNum(flat, ["spotPrice", "priceUsd"]),
    reserveUsd: pickNum(flat, ["reserveUsd", "poolReserveUsd", "tvlUsd"]),
    volume24hUsd: pickNum(flat, ["volume24hUsd"]),
    rangeMinPct: pickNum(flat, ["rangeMinPct"]),
    rangeMaxPct: pickNum(flat, ["rangeMaxPct"]),
    estFeeApr: pickNum(flat, ["estFeeApr", "feeAprPct", "estimatedBaseApr"]),
    ilAtMinPct: pickNum(flat, ["ilAtMinPct"]),
    ilAtMaxPct: pickNum(flat, ["ilAtMaxPct"]),
    probStayInRangePct: pickNum(flat, ["probStayInRangePct"]),
    probTouchLowerPct: pickNum(flat, ["probTouchLowerPct"]),
    probTouchUpperPct: pickNum(flat, ["probTouchUpperPct"]),
    var95Pct: pickNum(flat, ["var95Pct"]),
    cvar95Pct: pickNum(flat, ["cvar95Pct"]),
    maxDrawdownPct: pickNum(flat, ["maxDrawdownPct"]),
    sharpeRatio: pickNum(flat, ["sharpeRatio", "sharpeProxy"]),
    riskScore: pickNum(flat, ["riskScore"]),
    verdict: pickStr(flat, ["verdict"]),
    tokenProgram: pickStr(flat, ["tokenProgram"]),
    permanentDelegate: pickStr(flat, ["permanentDelegate"]),
    transferFeeBps: pickNum(flat, ["transferFeeBasisPoints", "transferFeeBps"]),
    mintAuthority: pickStr(flat, ["mintAuthority"]),
    freezeAuthority: pickStr(flat, ["freezeAuthority"]),
    top10Pct: pickNum(flat, ["top10SupplyPct", "top10HolderPct"]),
    jupiterImpactPct: pickNum(flat, ["jupiterPriceImpactPct", "priceImpactPct"]),
    singlePoolImpactPct: pickNum(flat, ["singlePoolImpactPct", "estimatedSlippagePct"]),
    shockPct: pickNum(flat, ["shockPct"]),
    hedgeShiftPct: pickNum(flat, ["hedgeShiftPct"]),
    goldWeightPct: pickNum(flat, ["goldWeightPct"]),
    usdcWeightPct: pickNum(flat, ["usdcWeightPct"]),
  };
}

function fmtUsd(val: number): string {
  return `$${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function fmtShortAddr(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

function buildLocalQuantAnswer(
  question: string,
  context?: Record<string, unknown>
): { answer: string; language: "vi" | "en" } {
  const lang = detectLanguage(question);
  const lower = question.toLowerCase();
  const c = extractContextMetrics(context);
  const assetLabel = c.poolName || c.symbol || c.nodeTitle || "pool hiện tại";
  const assetLabelEn = c.poolName || c.symbol || c.nodeTitle || "the selected pool";

  // 1. Permanent Delegate / Token-2022 / Authorities
  if (
    /permanent\s*delegate|u[ỷy]\s*quy[ềề]n\s*v[ĩi]nh\s*vi[ễe]n|token[\s-]*2022|token2022|transfer\s*hook|mint\s*authority|freeze\s*authority|clawback|pausable/i.test(
      lower
    )
  ) {
    if (lang === "vi") {
      const liveBits: string[] = [];
      if (c.tokenProgram) liveBits.push(`Chương trình token: **${c.tokenProgram}**`);
      if (c.permanentDelegate) {
        liveBits.push(
          `Permanent Delegate ĐANG BẬT (\`${fmtShortAddr(c.permanentDelegate)}\`)`
        );
      }
      if (c.transferFeeBps !== null) {
        liveBits.push(
          `Transfer Fee: **${c.transferFeeBps} bps (${(c.transferFeeBps / 100).toFixed(2)}%)**`
        );
      }
      if (c.riskScore !== null) liveBits.push(`Điểm an toàn tổng hợp: **${c.riskScore}/100**`);
      const liveSection =
        liveBits.length > 0 ? `\n\n**Dữ liệu on-chain của ${assetLabel}:** ${liveBits.join(" · ")}.` : "";

      return {
        language: "vi",
        answer:
          `**Token-2022 & Permanent Delegate hoạt động thế nào?**\n` +
          `- **SPL Token cổ điển** (\`Tokenkeg...\`) chỉ có 2 quyền nhạy cảm là *Mint Authority* (in thêm cung) và *Freeze Authority* (đóng băng ví).\n` +
          `- **Token-2022** (\`TokenzQd...\`) bổ sung các extension ở cấp bytecode như **Permanent Delegate**, **Transfer Fee**, **Transfer Hook**, và **Pausable**.\n` +
          `- **Permanent Delegate** cho phép một địa chỉ cố định được quyền **chuyển hoặc đốt (burn) token từ bất kỳ ví nào** mà không cần chữ ký của chủ ví. Với tài sản RWA được quản lý pháp lý (như NVDAx, PYUSD), tổ chức phát hành dùng extension này cho tuân thủ/thu hồi theo lệnh tòa; nhưng với memecoin/token lạ, đây là **rủi ro rug tuyệt đối**.\n` +
          `- **Transfer Hook** có thể chạy smart contract tuỳ ý mỗi lần swap/transfer (có nguy cơ chặn bán hoặc áp whitelist).` +
          liveSection,
      };
    }

    const liveBits: string[] = [];
    if (c.tokenProgram) liveBits.push(`Program: **${c.tokenProgram}**`);
    if (c.permanentDelegate) {
      liveBits.push(`Permanent Delegate ACTIVE (\`${fmtShortAddr(c.permanentDelegate)}\`)`);
    }
    if (c.transferFeeBps !== null) {
      liveBits.push(
        `Transfer Fee: **${c.transferFeeBps} bps (${(c.transferFeeBps / 100).toFixed(2)}%)**`
      );
    }
    if (c.riskScore !== null) liveBits.push(`Unified Safety Score: **${c.riskScore}/100**`);
    const liveSection =
      liveBits.length > 0 ? `\n\n**Live on-chain telemetry (${assetLabelEn}):** ${liveBits.join(" · ")}.` : "";

    return {
      language: "en",
      answer:
        `**Token-2022 & Permanent Delegate Explained**\n` +
        `- Legacy **SPL Token** (\`Tokenkeg...\`) only exposes *Mint Authority* (supply dilution) and *Freeze Authority* (account freeze).\n` +
        `- **Token-2022** (\`TokenzQd...\`) adds native mint extensions including **Permanent Delegate**, **Transfer Fee**, **Transfer Hook**, and **Pausable**.\n` +
        `- **Permanent Delegate** grants a fixed authority unrestricted power to **transfer or burn tokens from any holder's account** without their signature. On regulated RWAs (e.g., NVDAx, PYUSD) it exists for legal compliance/clawbacks; on unverified tokens it is a **critical rug vector**.\n` +
        `- Always verify whether *Transfer Hook* has a non-null \`programId\` and whether *Mint/Freeze* authorities are revoked before committing LP capital.` +
        liveSection,
    };
  }

  // 2. Transfer Fee
  if (/transfer\s*fee|ph[ií]\s*chuy[ểe]n|tax|thu[ếe]\s*giao\s*d[ịi]ch/i.test(lower)) {
    const feeLineVi =
      c.transferFeeBps !== null
        ? `\n\n**Token hiện tại (${assetLabel}):** Transfer Fee on-chain đang là **${c.transferFeeBps} bps (${(c.transferFeeBps / 100).toFixed(2)}%)**.`
        : "";
    const feeLineEn =
      c.transferFeeBps !== null
        ? `\n\n**Selected token (${assetLabelEn}):** On-chain Transfer Fee is **${c.transferFeeBps} bps (${(c.transferFeeBps / 100).toFixed(2)}%)**.`
        : "";

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**Token-2022 Transfer Fee ảnh hưởng gì tới trader & LP?**\n` +
            `- Khác với phí pool DEX (0.04%–0.30%), **Transfer Fee** bị trừ trực tiếp ở tầng giao thức mỗi khi token di chuyển giữa các ví hoặc vào/ra pool AMM.\n` +
            `- Phí thực tế khi mua rồi bán sẽ cộng dồn thành **2 lần Transfer Fee + trượt giá + phí DEX**. Ví dụ Transfer Fee 2% khiến chi phí khứ hồi tối thiểu ~4% trước cả khi tính slippage.\n` +
            `- Ngoài ra, nếu \`transferFeeConfigAuthority\` chưa bị thu hồi, nhà phát hành có thể tăng phí ở epoch sau.` +
            feeLineVi,
        }
      : {
          language: "en",
          answer:
            `**How Token-2022 Transfer Fees Impact Trading & LP**\n` +
            `- Unlike DEX pool fees (4–30 bps), a **Transfer Fee** is withheld at the token-program level on every transfer — including swaps and LP deposits/withdrawals.\n` +
            `- Round-trip execution cost compounds to **2× Transfer Fee + AMM fee + price impact**, which can silently erase tight CLMM fee APR.\n` +
            `- Even if the current rate is 0 bps, check whether \`transferFeeConfigAuthority\` is still active (the issuer could raise fees in a future epoch).` +
            feeLineEn,
        };
  }

  // 3. VaR / CVaR / Expected Shortfall / Correlation
  if (
    /\bvar\b|\bcvar\b|expected\s*shortfall|tail\s*risk|r[ủu]i\s*ro\s*[đd]u[ôo]i|t[ươu][ơo]ng\s*quan|correlation|sharpe|sortino|drawdown/i.test(
      lower
    )
  ) {
    const statsVi: string[] = [];
    if (c.var95Pct !== null) statsVi.push(`VaR 95%: **${c.var95Pct.toFixed(2)}%**`);
    if (c.cvar95Pct !== null) statsVi.push(`CVaR 95%: **${c.cvar95Pct.toFixed(2)}%**`);
    if (c.maxDrawdownPct !== null) statsVi.push(`Max Drawdown: **${c.maxDrawdownPct.toFixed(2)}%**`);
    if (c.sharpeRatio !== null) statsVi.push(`Sharpe: **${c.sharpeRatio.toFixed(2)}**`);
    if (c.capitalUsd !== null && c.cvar95Pct !== null) {
      const dollarTail = Math.abs((c.capitalUsd * c.cvar95Pct) / 100);
      statsVi.push(`tương đương **~${fmtUsd(dollarTail)}/ngày** trong vùng đuôi 5% xấu nhất với vốn ${fmtUsd(c.capitalUsd)}`);
    }

    const statsEn: string[] = [];
    if (c.var95Pct !== null) statsEn.push(`VaR 95%: **${c.var95Pct.toFixed(2)}%**`);
    if (c.cvar95Pct !== null) statsEn.push(`CVaR 95%: **${c.cvar95Pct.toFixed(2)}%**`);
    if (c.maxDrawdownPct !== null) statsEn.push(`Max Drawdown: **${c.maxDrawdownPct.toFixed(2)}%**`);
    if (c.sharpeRatio !== null) statsEn.push(`Sharpe: **${c.sharpeRatio.toFixed(2)}**`);
    if (c.capitalUsd !== null && c.cvar95Pct !== null) {
      const dollarTail = Math.abs((c.capitalUsd * c.cvar95Pct) / 100);
      statsEn.push(`roughly **~${fmtUsd(dollarTail)}/day** in the worst 5% tail on ${fmtUsd(c.capitalUsd)} capital`);
    }

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**Phân biệt VaR 95%, CVaR 95% (Expected Shortfall) & Ma trận Tương quan**\n` +
            `- **VaR 95%** là ngưỡng lỗ trong 1 ngày mà 95% số ngày lịch sử không tệ hơn mức đó — nhưng VaR không cho biết *khi sập quá ngưỡng thì lỗ sâu cỡ nào*.\n` +
            `- **CVaR 95% (Expected Shortfall)** lấy trung bình toàn bộ **5% số ngày tệ nhất** (luôn âm sâu hơn hoặc bằng VaR: \`CVaR <= VaR\`). Với crypto đuôi dày (fat tails), CVaR phản ánh sát rủi ro thực tế hơn nhiều.\n` +
            `- **Pearson Correlation Matrix** đo độ đồng pha giữa các tài sản trong rổ (từ -1 đến +1): phối tài sản tương quan thấp như **PAXG (Vàng)** và **USDC** giúp giảm mạnh CVaR và Max Drawdown.` +
            (statsVi.length > 0 ? `\n\n**Số liệu hiện tại của ${assetLabel}:** ${statsVi.join(" · ")}.` : ""),
        }
      : {
          language: "en",
          answer:
            `**VaR 95% vs. CVaR 95% (Expected Shortfall) & Correlation**\n` +
            `- **Historical VaR 95%** is the 5th-percentile daily return cutoff — it marks where the bad tail begins, but ignores how severe crashes get beyond that threshold.\n` +
            `- **CVaR 95% (Expected Shortfall)** averages all returns inside the **worst 5% tail** (always satisfying \`CVaR <= VaR\`). Because crypto returns exhibit heavy fat tails, CVaR is the gold-standard tail-risk metric.\n` +
            `- **Pearson Correlation** (\`[-1, +1]\`) reveals hidden co-movement: blending lower-correlation hedges like **PAXG Gold** and **USDC** materially compresses portfolio CVaR and Max Drawdown.` +
            (statsEn.length > 0 ? `\n\n**Current metrics (${assetLabelEn}):** ${statsEn.join(" · ")}.` : ""),
        };
  }

  // 4. Monte Carlo & First-Passage Barrier Touch
  if (
    /monte\s*carlo|barrier|ch[ạa]m\s*bi[êe]n|touch|fan\s*chart|bootstrap|x[áa]c\s*su[ấa]t|p5\b|p95\b/i.test(
      lower
    )
  ) {
    const mcVi: string[] = [];
    if (c.rangeMinPct !== null && c.rangeMaxPct !== null) {
      mcVi.push(`Khung giá: **${c.rangeMinPct}% đến +${c.rangeMaxPct}%**`);
    }
    if (c.probStayInRangePct !== null) {
      mcVi.push(`Xác suất kết thúc trong khung: **${c.probStayInRangePct.toFixed(1)}%**`);
    }
    if (c.probTouchLowerPct !== null) {
      mcVi.push(`Chạm biên dưới (First-Passage): **${c.probTouchLowerPct.toFixed(1)}%**`);
    }
    if (c.probTouchUpperPct !== null) {
      mcVi.push(`Chạm biên trên: **${c.probTouchUpperPct.toFixed(1)}%**`);
    }

    const mcEn: string[] = [];
    if (c.rangeMinPct !== null && c.rangeMaxPct !== null) {
      mcEn.push(`Range: **${c.rangeMinPct}% to +${c.rangeMaxPct}%**`);
    }
    if (c.probStayInRangePct !== null) {
      mcEn.push(`Terminal In-Range Prob: **${c.probStayInRangePct.toFixed(1)}%**`);
    }
    if (c.probTouchLowerPct !== null) {
      mcEn.push(`Touch Lower Barrier: **${c.probTouchLowerPct.toFixed(1)}%**`);
    }
    if (c.probTouchUpperPct !== null) {
      mcEn.push(`Touch Upper Barrier: **${c.probTouchUpperPct.toFixed(1)}%**`);
    }

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**Monte Carlo 1,000 đường đi & Xác suất chạm biên (First-Passage Barrier)**\n` +
            `- DaNeon dùng **Block Bootstrap 3 ngày** trên lợi suất log thực tế từ 90 ngày nến CoinGecko Pro (giữ nguyên hiện tượng *volatility clustering* và *fat tails*, thay vì giả định phân phối chuẩn đơn giản).\n` +
            `- **Fan Chart (P5 / P25 / P50 / P75 / P95)** cho thấy dải phân vị giá sau 30 ngày.\n` +
            `- **Touch Lower / Touch Upper** là xác suất *chạm biên ít nhất 1 lần trong bất kỳ ngày nào* từ ngày 1 đến ngày 30 — thường cao hơn nhiều so với xác suất giá nằm ngoài khung ở ngày cuối! Khi giá vượt ra ngoài khung, LP ngừng ăn phí và gánh toàn bộ rủi ro biến động một chiều.` +
            (mcVi.length > 0 ? `\n\n**Kết quả node hiện tại (${assetLabel}):** ${mcVi.join(" · ")}.` : ""),
        }
      : {
          language: "en",
          answer:
            `**1,000-Path Monte Carlo & First-Passage Barrier Probabilities**\n` +
            `- DaNeon simulates 1,000 price trajectories using a **3-day block bootstrap** over real 90-day CoinGecko Pro log returns, preserving empirical volatility clustering and fat tails.\n` +
            `- The **Fan Chart (P5 / P25 / P50 / P75 / P95)** maps price percentiles across the horizon.\n` +
            `- **Prob. Touch Lower / Upper** measures *first-passage barrier hits* on **any** day \`1..T\`, not just day \`T\`. Even if terminal In-Range % looks comfortable, a high Touch Lower % warns that you will likely face temporary out-of-range fee droughts or stop-loss pressure.` +
            (mcEn.length > 0 ? `\n\n**Selected node (${assetLabelEn}):** ${mcEn.join(" · ")}.` : ""),
        };
  }

  // 5. CLMM Impermanent Loss & Range Width
  if (
    /impermanent|\bil\b|clmm|khung\s*gi[áa]|range|out\s*of\s*range|fee\s*apr|capital\s*efficiency|hi[ệe]u\s*qu[ảa]\s*v[ốo]n|\blp\b/i.test(
      lower
    )
  ) {
    const lpVi: string[] = [];
    if (c.capitalUsd !== null) lpVi.push(`Vốn: **${fmtUsd(c.capitalUsd)}**`);
    if (c.rangeMinPct !== null && c.rangeMaxPct !== null) {
      lpVi.push(`Khung: **${c.rangeMinPct}% / +${c.rangeMaxPct}%**`);
    }
    if (c.estFeeApr !== null) lpVi.push(`Fee APR ước tính: **${c.estFeeApr.toFixed(1)}%**`);
    if (c.ilAtMinPct !== null) lpVi.push(`IL tại biên dưới: **${c.ilAtMinPct.toFixed(2)}%**`);
    if (c.ilAtMaxPct !== null) lpVi.push(`IL tại biên trên: **${c.ilAtMaxPct.toFixed(2)}%**`);

    const lpEn: string[] = [];
    if (c.capitalUsd !== null) lpEn.push(`Capital: **${fmtUsd(c.capitalUsd)}**`);
    if (c.rangeMinPct !== null && c.rangeMaxPct !== null) {
      lpEn.push(`Range: **${c.rangeMinPct}% / +${c.rangeMaxPct}%**`);
    }
    if (c.estFeeApr !== null) lpEn.push(`Est. Fee APR: **${c.estFeeApr.toFixed(1)}%**`);
    if (c.ilAtMinPct !== null) lpEn.push(`IL at Lower Bound: **${c.ilAtMinPct.toFixed(2)}%**`);
    if (c.ilAtMaxPct !== null) lpEn.push(`IL at Upper Bound: **${c.ilAtMaxPct.toFixed(2)}%**`);

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**CLMM Thanh khoản Tập trung & Impermanent Loss (IL)**\n` +
            `- Trong Raydium CLMM / Orca Whirlpool, thu hẹp khung giá \`[Min, Max]\` làm tăng mạnh **Capital Efficiency** và **Fee APR**, nhưng đồng thời khuếch đại **Impermanent Loss** theo hệ số tập trung.\n` +
            `- Khi giá giảm xuống dưới **Min**, vị thế LP tự động chuyển **100% sang token gốc** (bạn đang "bắt dao rơi" liên tục trên đường giảm) và **ngừng sinh phí**.\n` +
            `- Khi giá vượt lên trên **Max**, vị thế chuyển **100% sang tài sản định giá (USDC/SOL)** — bạn chốt lời sớm và bỏ lỡ phần tăng tiếp theo.\n` +
            `- Quy tắc thực chiến: chỉ thu hẹp khung khi *phí tích lũy 30 ngày* đủ lớn để bù đắp rủi ro chạm biên dưới từ mô phỏng Monte Carlo.` +
            (lpVi.length > 0 ? `\n\n**Thông số hiện tại (${assetLabel}):** ${lpVi.join(" · ")}.` : ""),
        }
      : {
          language: "en",
          answer:
            `**Concentrated Liquidity (CLMM) & Impermanent Loss Mechanics**\n` +
            `- Tightening your \`[Min, Max]\` range boosts **Capital Efficiency** and **Fee APR** while price trades inside the band, but magnifies **Impermanent Loss** if price trends out.\n` +
            `- Dropping below **Min** converts your position **100% into the falling base asset** and halts fee accrual.\n` +
            `- Rallying above **Max** converts your position **100% into the quote asset**, capping upside relative to 50/50 HODL.\n` +
            `- Rule of thumb: compare 30-day projected fee capture against Monte Carlo first-passage barrier touch probabilities before tightening.` +
            (lpEn.length > 0 ? `\n\n**Current parameters (${assetLabelEn}):** ${lpEn.join(" · ")}.` : ""),
        };
  }

  // 6. Jupiter Multi-Hop Routing & Slippage
  if (
    /jupiter|multi[\s-]*hop|rout(e|ing)|slippage|tr[ươu][ợo]t\s*gi[áa]|twap|chia\s*l[ệe]nh|amm|depth|thanh\s*kho[ảa]n/i.test(
      lower
    )
  ) {
    const jupVi: string[] = [];
    if (c.capitalUsd !== null) jupVi.push(`Cỡ lệnh: **${fmtUsd(c.capitalUsd)}**`);
    if (c.jupiterImpactPct !== null) {
      jupVi.push(`Jupiter Impact thực tế: **${c.jupiterImpactPct.toFixed(3)}%**`);
    }
    if (c.singlePoolImpactPct !== null) {
      jupVi.push(`Ước tính 1 pool AMM: **${c.singlePoolImpactPct.toFixed(2)}%**`);
    }
    if (c.reserveUsd !== null) jupVi.push(`TVL pool: **${fmtUsd(c.reserveUsd)}**`);

    const jupEn: string[] = [];
    if (c.capitalUsd !== null) jupEn.push(`Order Size: **${fmtUsd(c.capitalUsd)}**`);
    if (c.jupiterImpactPct !== null) {
      jupEn.push(`Live Jupiter Impact: **${c.jupiterImpactPct.toFixed(3)}%**`);
    }
    if (c.singlePoolImpactPct !== null) {
      jupEn.push(`Single-Pool AMM Est: **${c.singlePoolImpactPct.toFixed(2)}%**`);
    }
    if (c.reserveUsd !== null) jupEn.push(`Pool TVL: **${fmtUsd(c.reserveUsd)}**`);

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**Vì sao Jupiter Multi-Hop Routing thường vượt trội hơn swap qua 1 pool đơn lẻ?**\n` +
            `- Nếu đẩy toàn bộ lệnh vào một pool AMM có TVL mỏng, công thức \`x·y = k\` khiến trượt giá tăng nhanh theo \`size / (0.42 × TVL + size)\`.\n` +
            `- **Jupiter Aggregator** chia nhỏ lệnh song song qua nhiều DEX (Raydium CLMM, Orca, Meteora DLMM, BisonFi...) và đi qua các chặng trung gian (VD: \`USDC → SOL → TOKEN\`) để gom thanh khoản toàn mạng Solana.\n` +
            `- Ngược lại, nếu **chính Jupiter impact cũng vượt >1.5%**, điều đó cảnh báo thanh khoản tổng toàn thị trường đang mỏng — bạn nên chia lệnh **TWAP** thành nhiều phần nhỏ.` +
            (jupVi.length > 0 ? `\n\n**Dữ liệu thực thi (${assetLabel}):** ${jupVi.join(" · ")}.` : ""),
        }
      : {
          language: "en",
          answer:
            `**Why Jupiter Multi-Hop Routing Beats Single-Pool Execution**\n` +
            `- Routing a large order through one AMM pool incurs constant-product impact approximated by \`size / (0.42 × TVL + size) + fee\`.\n` +
            `- **Jupiter** splits flow across multiple Solana DEXs (Raydium CLMM, Orca, Meteora DLMM, etc.) and multi-hop bridges (\`USDC → SOL → TOKEN\`) to tap deeper aggregate liquidity.\n` +
            `- However, when **Jupiter's own price impact exceeds ~1.5%**, global on-chain depth is genuinely thin — split your entry via **TWAP** tranches instead of market-buying in one block.` +
            (jupEn.length > 0 ? `\n\n**Live execution snapshot (${assetLabelEn}):** ${jupEn.join(" · ")}.` : ""),
        };
  }

  // 7. Shockwave / Hedge / RWA (NVDAx, PAXG)
  if (
    /shock|crash|s[ậa]p|hedge|ph[òo]ng\s*v[ệe]|rwa|nvdax|paxg|gold|v[àa]ng|sol[\s-]*paired/i.test(
      lower
    )
  ) {
    const hVi: string[] = [];
    if (c.shockPct !== null) hVi.push(`Kịch bản cú sốc SOL: **${c.shockPct}%**`);
    if (c.hedgeShiftPct !== null) hVi.push(`Tỷ trọng Hedge Shield: **${c.hedgeShiftPct}%**`);
    if (c.goldWeightPct !== null) hVi.push(`PAXG Vàng: **${c.goldWeightPct}%**`);
    if (c.usdcWeightPct !== null) hVi.push(`USDC: **${c.usdcWeightPct}%**`);

    const hEn: string[] = [];
    if (c.shockPct !== null) hEn.push(`SOL Shock Scenario: **${c.shockPct}%**`);
    if (c.hedgeShiftPct !== null) hEn.push(`Hedge Shield Shift: **${c.hedgeShiftPct}%**`);
    if (c.goldWeightPct !== null) hEn.push(`PAXG Gold: **${c.goldWeightPct}%**`);
    if (c.usdcWeightPct !== null) hEn.push(`USDC: **${c.usdcWeightPct}%**`);

    return lang === "vi"
      ? {
          language: "vi",
          answer:
            `**Cơ chế Phòng vệ Cú sốc (Shockwave) & RWA (NVDAx / PAXG)**\n` +
            `- Với các pool ghép cặp **TOKEN / SOL**, khi SOL sập mạnh thì **cả 2 chân LP cùng giảm giá** (rủi ro kép / compound SOL beta), khiến drawdown sâu hơn nhiều so với cặp ghép USDC.\n` +
            `- Dịch chuyển một phần vốn sang bộ đệm **PAXG (Vàng token hóa)** + **USDC** làm giảm tương quan hệ thống, giữ dry powder để cân bằng lại khi thị trường hoảng loạn.\n` +
            `- Lưu ý riêng với RWA như **NVDAx**: dù giá bám cổ phiếu NVIDIA ngoài đời thực, trên Solana đây là **Token-2022** có Permanent Delegate của đơn vị phát hành và thanh khoản cuối tuần có thể mỏng hơn giờ mở cửa Mỹ.` +
            (hVi.length > 0 ? `\n\n**Cấu hình hiện tại (${assetLabel}):** ${hVi.join(" · ")}.` : ""),
        }
      : {
          language: "en",
          answer:
            `**Shockwave Stress Testing & RWA Hedging (NVDAx / PAXG)**\n` +
            `- On **TOKEN / SOL** pools, a sharp SOL selloff creates **compound drawdown**: both the base token (high beta) and the SOL quote leg drop simultaneously, unlike USDC-paired pools.\n` +
            `- Shifting part of your allocation into **PAXG (Tokenized Gold)** + **USDC** compresses portfolio beta and preserves dry powder for rebalancing.\n` +
            `- For tokenized equities like **NVDAx**, remember two Solana-specific nuances: Token-2022 compliance extensions (Permanent Delegate) and thinner weekend DEX liquidity outside US market hours.` +
            (hEn.length > 0 ? `\n\n**Current configuration (${assetLabelEn}):** ${hEn.join(" · ")}.` : ""),
        };
  }

  // 8. General context-aware summary & guidance
  const summaryLinesVi: string[] = [];
  const summaryLinesEn: string[] = [];

  if (c.spotPrice !== null) {
    summaryLinesVi.push(`- **Giá spot:** ${fmtUsd(c.spotPrice)}`);
    summaryLinesEn.push(`- **Spot Price:** ${fmtUsd(c.spotPrice)}`);
  }
  if (c.capitalUsd !== null) {
    summaryLinesVi.push(`- **Vốn mô phỏng:** ${fmtUsd(c.capitalUsd)}`);
    summaryLinesEn.push(`- **Position Capital:** ${fmtUsd(c.capitalUsd)}`);
  }
  if (c.reserveUsd !== null) {
    summaryLinesVi.push(`- **Thanh khoản pool (TVL):** ${fmtUsd(c.reserveUsd)}`);
    summaryLinesEn.push(`- **Pool Liquidity (TVL):** ${fmtUsd(c.reserveUsd)}`);
  }
  if (c.riskScore !== null || c.tokenProgram) {
    const prog = c.tokenProgram ? ` (${c.tokenProgram})` : "";
    const sc = c.riskScore !== null ? `${c.riskScore}/100` : "N/A";
    const vd = c.verdict ? ` — ${c.verdict}` : "";
    summaryLinesVi.push(`- **An toàn on-chain:** Điểm **${sc}**${prog}${vd}`);
    summaryLinesEn.push(`- **On-Chain Safety:** Score **${sc}**${prog}${vd}`);
  }
  if (c.top10Pct !== null) {
    summaryLinesVi.push(`- **Tập trung Top-10 ví:** **${c.top10Pct.toFixed(1)}%** nguồn cung`);
    summaryLinesEn.push(`- **Top-10 Holder Share:** **${c.top10Pct.toFixed(1)}%** of supply`);
  }
  if (c.jupiterImpactPct !== null) {
    summaryLinesVi.push(
      `- **Trượt giá Jupiter:** **${c.jupiterImpactPct.toFixed(3)}%**` +
        (c.singlePoolImpactPct !== null
          ? ` (so với ~${c.singlePoolImpactPct.toFixed(2)}% trên 1 pool đơn)`
          : "")
    );
    summaryLinesEn.push(
      `- **Jupiter Execution Impact:** **${c.jupiterImpactPct.toFixed(3)}%**` +
        (c.singlePoolImpactPct !== null
          ? ` (vs ~${c.singlePoolImpactPct.toFixed(2)}% single-pool est.)`
          : "")
    );
  }
  if (c.rangeMinPct !== null && c.rangeMaxPct !== null) {
    summaryLinesVi.push(
      `- **Khung CLMM:** **${c.rangeMinPct}% đến +${c.rangeMaxPct}%**` +
        (c.probStayInRangePct !== null
          ? ` · Monte Carlo In-Range: **${c.probStayInRangePct.toFixed(1)}%**`
          : "")
    );
    summaryLinesEn.push(
      `- **CLMM Band:** **${c.rangeMinPct}% to +${c.rangeMaxPct}%**` +
        (c.probStayInRangePct !== null
          ? ` · Monte Carlo In-Range: **${c.probStayInRangePct.toFixed(1)}%**`
          : "")
    );
  }
  if (c.var95Pct !== null || c.cvar95Pct !== null) {
    summaryLinesVi.push(
      `- **Rủi ro đuôi:** VaR 95% **${c.var95Pct !== null ? `${c.var95Pct.toFixed(2)}%` : "N/A"}** · CVaR 95% **${c.cvar95Pct !== null ? `${c.cvar95Pct.toFixed(2)}%` : "N/A"}**`
    );
    summaryLinesEn.push(
      `- **Tail Risk:** VaR 95% **${c.var95Pct !== null ? `${c.var95Pct.toFixed(2)}%` : "N/A"}** · CVaR 95% **${c.cvar95Pct !== null ? `${c.cvar95Pct.toFixed(2)}%` : "N/A"}**`
    );
  }

  if (lang === "vi") {
    const contextBlock =
      summaryLinesVi.length > 0
        ? `**Tóm tắt nhanh thông số đang mở (${assetLabel}):**\n${summaryLinesVi.join("\n")}\n\n`
        : "";
    return {
      language: "vi",
      answer:
        `${contextBlock}**Checklist kiểm tra nhanh trước khi xuống tiền:**\n` +
        `1. **On-chain Bytecode:** Kiểm tra \`Permanent Delegate\`, \`Transfer Fee\`, \`Mint/Freeze Authority\` và tỷ lệ nắm giữ Top-10.\n` +
        `2. **Thực thi lệnh:** So sánh trượt giá thực tế của **Jupiter multi-hop** với độ sâu pool đơn (chia TWAP nếu impact >1%).\n` +
        `3. **Rủi ro định lượng:** Đối chiếu xác suất chạm biên dưới (Monte Carlo) và **CVaR 95%** trước khi thu hẹp khung CLMM.\n\n` +
        `Bạn có thể hỏi sâu hơn về *Permanent Delegate*, *Transfer Fee*, *VaR/CVaR*, *Monte Carlo chạm biên*, *CLMM Impermanent Loss*, hoặc *Jupiter routing*.`,
    };
  }

  const contextBlock =
    summaryLinesEn.length > 0
      ? `**Live Snapshot (${assetLabelEn}):**\n${summaryLinesEn.join("\n")}\n\n`
      : "";
  return {
    language: "en",
    answer:
      `${contextBlock}**Pre-Trade Quant & On-Chain Checklist:**\n` +
      `1. **Mint Bytecode:** Check Token-2022 \`Permanent Delegate\`, \`Transfer Fee\`, \`Mint/Freeze Authority\`, and Top-10 concentration.\n` +
      `2. **Execution Quality:** Compare live **Jupiter multi-hop** impact against single-pool depth (split via TWAP if impact exceeds ~1%).\n` +
      `3. **Tail & Range Risk:** Weigh Monte Carlo first-passage barrier touch probabilities and **CVaR 95%** before tightening CLMM bounds.\n\n` +
      `Ask me specifically about *Permanent Delegate*, *Transfer Fee*, *VaR/CVaR*, *Monte Carlo barrier touch*, *CLMM Impermanent Loss*, or *Jupiter routing*.`,
  };
}

async function callOpenAiCompatibleSideQa(
  question: string,
  context: Record<string, unknown> | undefined,
  history: ChatTurn[]
): Promise<string | null> {
  const apiKey = process.env.LLM_API_KEY?.trim();
  if (!apiKey) return null;

  const baseUrl = (
    process.env.LLM_BASE_URL?.trim() || "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const model = process.env.LLM_MODEL?.trim() || "deepseek-flash";
  const disableThinking =
    process.env.LLM_THINKING?.trim().toLowerCase() === "disabled" ||
    baseUrl.toLowerCase().includes("deepseek.com");

  let serializedContext = "None provided";
  if (context && Object.keys(context).length > 0) {
    try {
      serializedContext = JSON.stringify(context).slice(0, 4000);
    } catch {
      serializedContext = "Unavailable";
    }
  }

  const systemPrompt = `You are DaNeon's concise, institutional Solana DeFi & Quantitative Risk Copilot inside the Right Sidebar "Side Question" Q&A pane.
- Reply in the SAME language as the user's question (Vietnamese if asked in Vietnamese, English if asked in English).
- Keep answers crisp (4-7 short bullets or 2 concise paragraphs), mathematically accurate, and grounded strictly in the live telemetry provided in CONTEXT.
- Never invent or hallucinate numbers that are not present in CONTEXT; if a metric is absent, explain the concept clearly without making up values.
- Topics you excel at: Solana SPL vs Token-2022 extensions (Permanent Delegate, Transfer Fee, Transfer Hook, Mint/Freeze Authority), Jupiter multi-hop routing vs single-pool AMM constant-product slippage, CLMM concentrated liquidity & Impermanent Loss, 1,000-path Block-Bootstrap Monte Carlo first-passage barrier probabilities, Historical VaR 95% & CVaR 95% (Expected Shortfall), Pearson correlation, and RWA/Gold (NVDAx/PAXG) crash hedging.

ACTIVE NODE CONTEXT:
${serializedContext}`;

  const sanitizedHistory = history
    .slice(-6)
    .filter(
      (m) =>
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim().length > 0
    )
    .map((m) => ({
      role: m.role,
      content: m.content.trim().slice(0, 1200),
    }));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: 650,
        ...(disableThinking ? { thinking: { type: "disabled" } } : {}),
        messages: [
          { role: "system", content: systemPrompt },
          ...sanitizedHistory,
          { role: "user", content: question },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) return null;
    return content.trim();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const question =
      typeof body?.question === "string" ? body.question.trim() : "";

    if (!question) {
      return NextResponse.json(
        { error: "question is required" },
        { status: 400 }
      );
    }

    const context =
      body?.context && typeof body.context === "object" && !Array.isArray(body.context)
        ? (body.context as Record<string, unknown>)
        : undefined;

    const history: ChatTurn[] = Array.isArray(body?.history)
      ? (body.history as ChatTurn[])
      : [];

    const language = detectLanguage(question);
    const llmAnswer = await callOpenAiCompatibleSideQa(question, context, history);

    if (llmAnswer) {
      return NextResponse.json({
        answer: llmAnswer,
        reply: llmAnswer,
        source: "llm" as const,
        language,
        answeredAt: new Date().toISOString(),
      });
    }

    const local = buildLocalQuantAnswer(question, context);
    return NextResponse.json({
      answer: local.answer,
      reply: local.answer,
      source: "local" as const,
      language: local.language,
      answeredAt: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      { error: "Invalid request payload" },
      { status: 400 }
    );
  }
}
