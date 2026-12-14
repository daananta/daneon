import { afterEach, describe, expect, it, vi } from "vitest";
import { classify } from "../harness/advice";
import { readIntent } from "../harness/intent";
import { mismatch } from "../harness/intent-check";
import { buildStarterFallbackIR, translatePromptToStrategyIR, validateStrategyIR } from "../strategy-ir";
import cases from "./fixtures/assistant-deepseek.json";

afterEach(() => vi.unstubAllGlobals());

describe("offline replay of recorded DeepSeek Flash completions", () => {
  it.each(cases)("accepts $expected", async ({ locale, prompt, ir }) => {
    const provider = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(ir) } }] }));
    vi.stubGlobal("fetch", provider);
    const uiLocale = locale === "en" ? "en" : "vi";
    const result = await translatePromptToStrategyIR({
      prompt, uiLocale, activeSymbol: "SOL",
      config: { apiKey: "fixture", baseUrl: "https://example.invalid", model: "test" },
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(result.error).toBeUndefined();
    // Long leg IDs are canonicalized by the validator before the compiler receives them.
    const normalized = validateStrategyIR(ir).ir;
    expect(normalized).toBeDefined();
    expect(result.ir).toEqual(normalized);
    const intent = readIntent(prompt, uiLocale);
    expect(classify(intent)).toEqual({});
    expect(mismatch(intent, result.ir!)).toBeUndefined();
    const local = buildStarterFallbackIR(prompt, uiLocale, "SOL", "USDC");
    if (local.mode !== "out-of-scope" && !mismatch(intent, local)) {
      expect(local).toMatchObject({ mode: ir.mode, capital: ir.capital, horizonDays: ir.horizonDays });
    }
  });
});

describe("a prohibition never becomes a buy instruction", () => {
  it.each([
    "Buy BONK for 85 USDC. Do not buy BONK.",
    "Buy 85 USDC of wSOL. Do not buy SOL.",
    "Do not buy SOL or buy BONK for 85 USDC.",
    "Buy BONK and WIF with $85. Do not buy SOL.",
    "Buy SOL. Do not buy SOL. Check token BONK with $85.",
    "Don't buy anything. Check buying BONK for $85.",
    "Không mua SOL với 85 USDC.",
    "Đừng mua BONK với 85 USDC.",
    "Gửi 875 USDC vào Kamino, không mua gì cả.",
  ])("keeps the request read-only for %s", prompt => {
    expect(classify(readIntent(prompt, "vi"))).toEqual({ advice: "analysis" });
    expect(buildStarterFallbackIR(prompt, "vi").mode).toBe("out-of-scope");
  });

  it("preserves the queried token when no purchase is intended", () => {
    const intent = readIntent("Do not buy SOL. Is BONK safe?", "en");
    expect(classify(intent)).toEqual({ market: "risk" });
    expect(intent.target).toBe("BONK");
    expect(intent.buy).toBe(false);
  });

  it("locks the permitted asset and rejects other assets, even if the chart names them", () => {
    const intent = readIntent("Don't buy SOL. Check buying $85 worth of bonk, SL 9%, TP 21%.", "en");
    expect(classify(intent)).toEqual({});
    expect(intent.target).toBe("BONK");
    const ir = validateStrategyIR(cases[9].ir).ir!;
    expect(mismatch(intent, ir)).toBeUndefined();
    const spot = ir.legs.find(l => l.kind === "spot")!;
    for (const asset of ["SOL", "wSOL", "WIF"]) {
      expect(mismatch(intent, { ...ir, legs: [{ ...spot, asset }] })).toBeTruthy();
    }
    expect(mismatch(readIntent("Do not buy BONK for $85.", "en"), ir)).toBeTruthy();
  });

  it("accepts only the funded supply, including the quoted APR and protocol", () => {
    const intent = readIntent(cases[1].prompt, "vi");
    const ir = validateStrategyIR(cases[1].ir).ir!;
    const supply = ir.legs.find(l => l.kind === "supply")!;
    expect(mismatch(intent, ir)).toBeUndefined();
    for (const legs of [[], [{ ...supply, asset: "SOL" }], [{ ...supply, aprPct: 54 }],
      [{ ...supply, protocol: "drift" as const }], [{ ...supply, funding: { ...supply.funding, weightPct: 50 } }],
      [supply, { ...supply, id: "extra", kind: "spot" as const, asset: "SOL" }]]) {
      expect(mismatch(intent, { ...ir, legs })).toBeTruthy();
    }
  });
});

describe("loss budget versus capital", () => {
  it.each(["My maximum loss is $78. Use $1,560.", "$1,560 max loss budget is $78.",
    "For $1,560, loss cap is $78.", "Mức lỗ là 78 USDC. Vốn 1560 USDC."])("separates %s", prompt => {
    expect(readIntent(prompt, "en")).toMatchObject({ capital: { amount: 1560 }, loss: 78, invalid: false });
  });

  it("does not guess a principal or silently substitute the default shock", () => {
    expect(readIntent("My loss limit is $78", "en").capital).toBeUndefined();
    expect(readIntent("My loss limit is $78. Use $500 or $600.", "en").invalid).toBe(true);
    const prompt = "My max loss budget is $78 in a 45% crash. Use $1,560 over 36 days.";
    const intent = readIntent(prompt, "en");
    expect(mismatch(intent, validateStrategyIR(cases[11].ir).ir!)).toBeTruthy();
    expect(buildStarterFallbackIR(prompt, "en")).toMatchObject({ capital: { amount: 1560 },
      horizonDays: 36, maxLossUsd: 78, crashShockPct: -45 });
  });
});
