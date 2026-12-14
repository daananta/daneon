import { describe, expect, it } from "vitest";
import {
  SLASH_COMMAND_CATALOG,
  computeRsi14,
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
} from "@/lib/commands";

describe("computeRsi14", () => {
  it("returns null when fewer than 15 valid closes are provided", () => {
    expect(computeRsi14([])).toBeNull();
    expect(computeRsi14(Array.from({ length: 14 }, (_, i) => 100 + i))).toBeNull();
    expect(computeRsi14([100, Number.NaN, 102, Number.POSITIVE_INFINITY])).toBeNull();
  });

  it("handles monotonic up, monotonic down, and flat series cleanly", () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i * 2);
    const down = Array.from({ length: 20 }, (_, i) => 200 - i * 2);
    const flat = Array.from({ length: 20 }, () => 150);

    expect(computeRsi14(up)).toBe(100);
    expect(computeRsi14(down)).toBe(0);
    expect(computeRsi14(flat)).toBe(50);
  });

  it("computes standard Wilder 14-period RSI rounded to 1 decimal", () => {
    // Classic 15-bar mixed series: 10 gains of +2, 4 losses of -1 -> avgGain=20/14, avgLoss=4/14, RS=5 -> RSI=83.3
    const closes = [100];
    const deltas = [2, -1, 2, 2, -1, 2, 2, 2, -1, 2, 2, -1, 2, 2];
    for (const d of deltas) closes.push(closes[closes.length - 1] + d);
    expect(computeRsi14(closes)).toBe(83.3);

    // Extra bar with -4 pulls RSI down via Wilder smoothing
    closes.push(closes[closes.length - 1] - 4);
    const smoothed = computeRsi14(closes);
    expect(smoothed).not.toBeNull();
    expect(smoothed!).toBeGreaterThan(60);
    expect(smoothed!).toBeLessThan(83.3);
  });
});

describe("parseSlashCommand", () => {
  it("parses /compare symbols, strips $, uppercases, deduplicates, and caps at 4", () => {
    expect(parseSlashCommand("/compare $SOL $ETH $JUP")).toEqual({
      kind: "compare",
      symbols: ["SOL", "ETH", "JUP"],
    });
    expect(parseSlashCommand("/compare SOL cbBTC WETH BONK WIF")).toEqual({
      kind: "compare",
      symbols: ["SOL", "CBBTC", "WETH", "BONK"],
    });
    expect(parseSlashCommand("/compare $sol, $SOL, $jup")).toEqual({
      kind: "compare",
      symbols: ["SOL", "JUP"],
    });
  });

  it("parses compare presets, /whale, /save, /load, /reset, and rejects non-commands", () => {
    expect(parseSlashCommand("/compare ai")).toEqual({ kind: "compare", symbols: [], preset: "ai-meme" });
    expect(parseSlashCommand("/ai-meme")).toEqual({ kind: "compare", symbols: [], preset: "ai-meme" });
    expect(parseSlashCommand("/meme")).toEqual({ kind: "compare", symbols: [], preset: "ai-meme" });
    expect(parseSlashCommand("/compare rwa")).toEqual({ kind: "compare", symbols: [], preset: "rwa" });
    expect(parseSlashCommand("/compare")).toEqual({ kind: "compare", symbols: [], preset: "top" });

    expect(parseSlashCommand("/whale $SOL")).toEqual({ kind: "whale", symbol: "SOL" });
    expect(parseSlashCommand("/whale wif")).toEqual({ kind: "whale", symbol: "WIF" });
    expect(parseSlashCommand("/whale")).toEqual({ kind: "whale", symbol: "" });

    expect(parseSlashCommand("/save My Strategy")).toEqual({ kind: "save", name: "My Strategy" });
    expect(parseSlashCommand("/save")).toEqual({ kind: "save", name: "Workspace" });
    expect(parseSlashCommand("/load")).toEqual({ kind: "load", name: "" });
    expect(parseSlashCommand("/load My Strategy")).toEqual({ kind: "load", name: "My Strategy" });
    expect(parseSlashCommand("/reset")).toEqual({ kind: "reset" });

    expect(parseSlashCommand("hello world")).toBeNull();
    expect(parseSlashCommand("/unknown foo")).toBeNull();
    expect(SLASH_COMMAND_CATALOG.length).toBeGreaterThanOrEqual(5);
  });
});

describe("detectInstantCommandFromNaturalPrompt", () => {
  it("fast-paths obvious Vietnamese & English multi-compare and whale prompts", () => {
    expect(
      detectInstantCommandFromNaturalPrompt(
        "So sánh volume và holders của 3 con memecoin hot nhất Solana hệ AI hiện tại",
      ),
    ).toEqual({ kind: "compare", symbols: [], preset: "ai-meme" });

    expect(detectInstantCommandFromNaturalPrompt("So sánh SOL và cbBTC và WETH")).toEqual({
      kind: "compare",
      symbols: ["SOL", "CBBTC", "WETH"],
    });

    expect(detectInstantCommandFromNaturalPrompt("Compare $SOL vs $ETH vs $JUP")).toEqual({
      kind: "compare",
      symbols: ["SOL", "ETH", "JUP"],
    });

    expect(
      detectInstantCommandFromNaturalPrompt("Xem ví cá voi gom mạnh lúc nến SOL tăng"),
    ).toEqual({ kind: "whale", symbol: "SOL" });

    expect(
      detectInstantCommandFromNaturalPrompt("Show top whale accumulators buying $WIF spikes"),
    ).toEqual({ kind: "whale", symbol: "WIF" });

    expect(detectInstantCommandFromNaturalPrompt("So sánh các token RWA hot nhất Solana")).toEqual({
      kind: "compare",
      symbols: [],
      preset: "rwa",
    });
  });

  it("does NOT intercept complex bespoke GenUI, What-If LP, or Token-2022 basket prompts", () => {
    expect(
      detectInstantCommandFromNaturalPrompt(
        "Tôi đang giữ 80 SOL giá vốn $110, định vay thêm $3,000 USDC tính giá thanh lý",
      ),
    ).toBeNull();
    expect(
      detectInstantCommandFromNaturalPrompt(
        "So sánh tách 2 nhánh What-If Tight LP vs Wide LP cho SOL với vốn $10,000",
      ),
    ).toBeNull();
    expect(
      detectInstantCommandFromNaturalPrompt(
        "Phân tích token NVDAx với vốn $20,000, kiểm tra Token-2022 và dựng rổ phòng thủ cùng PAXG",
      ),
    ).toBeNull();
    // P0-1 regression: LP / Impermanent Loss / HODL simulation with SOL/USDC pair must NEVER hijack to /compare
    expect(
      detectInstantCommandFromNaturalPrompt(
        "Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC khoảng ±15% trong 30 ngày, tính rõ Impermanent Loss, phí LP và so sánh với HODL",
      ),
    ).toBeNull();
    expect(
      detectInstantCommandFromNaturalPrompt(
        "Compare SOL/USDC LP fee yield vs HODL with ±10% range",
      ),
    ).toBeNull();
    // Single trading pair like SOL/USDC is collapsed to base token (never split into 2 comparison tokens)
    expect(detectInstantCommandFromNaturalPrompt("So sánh pool SOL/USDC với hôm qua")).toBeNull();
  });

  it("contains no stale Whiteboard copy in SLASH_COMMAND_CATALOG", () => {
    for (const item of SLASH_COMMAND_CATALOG) {
      expect(item.labelVi.toLowerCase()).not.toContain("whiteboard");
      expect(item.labelEn.toLowerCase()).not.toContain("whiteboard");
    }
  });
});
