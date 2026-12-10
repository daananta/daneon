import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import type {
  SemanticFidelityResult,
  SemanticFidelityStatus,
} from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";

export type { SemanticFidelityResult, SemanticFidelityStatus };

/**
 * Minimal structural input matching `PromptIntentContext` (from `src/lib/genui/prompt-parser.ts`)
 * so Semantic Fidelity verification stays decoupled from parser internals and accepts both full
 * `PromptIntentContext` objects and lightweight test fixtures.
 */
export interface SemanticIntentContextInput {
  locale?: "vi" | "en";
  primaryIntent?: string;
  flags?: {
    hasLeverageOrBorrow?: boolean;
    hasLiquidStaking?: boolean;
    hasClmmLp?: boolean;
    isPureUnleveragedClmmLp?: boolean;
    hasMultiStepExecution?: boolean;
    hasHistoricalBacktest?: boolean;
    hasExplicitShockTable?: boolean;
    hasLiquidationRequest?: boolean;
    isSequentialChain?: boolean;
  };
  primarySymbol?: string | null;
  secondarySymbols?: string[];
  params?: {
    capital?: {
      principal?: {
        amount: number;
        unit: string;
        denomination: "usd" | "token" | "vnd";
      } | null;
      resolvedUsd?: number | null;
      valuationPriceUsd?: number | null;
      explicitBorrowUsd?: number | null;
      maxLossUsd?: number | null;
    };
    lpRange?: { lowerPct: number; upperPct: number; symmetric: boolean } | null;
    lpRangeLowerPct?: number | null;
    lpRangeUpperPct?: number | null;
    shockRange?: { minPct: number; maxPct: number } | null;
    pointShockPct?: number | null;
    stopLossPct?: number | null;
    takeProfitPct?: number | null;
    horizonDays?: number | null;
    staking?: {
      protocol?: string | null;
      inputSymbol?: string;
      outputSymbol?: string;
      aprPct?: number;
    } | null;
    lending?: {
      protocol?: string | null;
      collateralSymbol?: string;
      borrowSymbol?: string;
      ltvPct?: number;
      liquidationLtvPct?: number;
      leverageX?: number;
      borrowAprPct?: number;
      explicitBorrowUsd?: number;
    } | null;
    lp?: {
      protocol?: string | null;
      pairSymbols?: [string, string];
      borrowSwapToBasePct?: number;
      lpAprPct?: number;
    } | null;
    allocationLegs?: Array<{
      kind: "spot" | "stake" | "lp" | "hedge" | "reserve";
      symbol?: string;
      weightPct: number;
    }>;
    protocolSteps?: Array<{
      order: number;
      protocol: string | null;
      action: string;
      inputSymbol?: string;
      outputSymbol?: string;
      fractionPct?: number;
      aprPct?: number;
      ltvPct?: number;
      range?: { lowerPct: number; upperPct: number; symmetric: boolean };
      clauseText?: string;
    }>;
    requestedOutputs?: {
      liquidationPrice?: boolean;
      netPnl?: boolean;
      shockTable?: boolean;
      executionPipeline?: boolean;
      expectedStepCount?: number | null;
      historicalBacktest?: boolean;
    };
  };
}

const PROTOCOL_NORMALIZE_MAP: Record<string, string> = {
  jito: "jito",
  jitosol: "jito",
  marinade: "marinade",
  msol: "marinade",
  blazestake: "blazestake",
  bsol: "blazestake",
  kamino: "kamino",
  marginfi: "marginfi",
  drift: "drift",
  jupiter: "jupiter",
  orca: "orca",
  whirlpool: "orca",
  whirlpools: "orca",
  raydium: "raydium",
  meteora: "meteora",
  dlmm: "meteora",
};

const PROTOCOL_TEXT_PATTERNS: Record<string, RegExp> = {
  jito: /\bjito(?:sol)?\b/i,
  marinade: /\b(?:marinade|msol)\b/i,
  blazestake: /\b(?:blazestake|bsol)\b/i,
  kamino: /\bkamino\b/i,
  marginfi: /\bmarginfi\b/i,
  drift: /\bdrift\b/i,
  jupiter: /\bjupiter\b/i,
  orca: /\b(?:orca|whirlpools?)\b/i,
  raydium: /\braydium\b/i,
  meteora: /\b(?:meteora|dlmm)\b/i,
};

const STABLE_OR_QUOTE_SYMBOLS = new Set([
  "USDC",
  "USDT",
  "PYUSD",
  "USDY",
  "USD",
  "VND",
]);

const NEGATED_LEVERAGE_TEXT_RE =
  /\b(?:unleveraged|non[\s-]?leveraged|no\s+(?:leverage|borrow|debt|liquidation)|zero\s+(?:leverage|debt|liquidation)|without\s+(?:leverage|borrow|debt|liquidation))\b|không\s+(?:dùng\s+|có\s+|bị\s+|lo\s*)?(?:đòn\s*bẩy|vay|nợ|thanh\s*lý|margin)|0\s*(?:rủi\s*ro\s*)?thanh\s*lý/gi;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const EXECUTABLE_PROTOCOLS = new Set([
  "jito",
  "kamino",
  "jupiter",
  "orca",
  "raydium",
  "meteora",
]);

function normalizeProtocolName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (!key || key === "reserve" || key === "hold" || key === "usdc") return null;
  return PROTOCOL_NORMALIZE_MAP[key] ?? key;
}

function collectRequiredProtocols(intentCtx: SemanticIntentContextInput): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const norm = normalizeProtocolName(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      ordered.push(norm);
    }
  };

  for (const step of intentCtx.params?.protocolSteps ?? []) {
    add(step.protocol);
  }
  add(intentCtx.params?.staking?.protocol);
  add(intentCtx.params?.lending?.protocol);
  add(intentCtx.params?.lp?.protocol);

  return ordered;
}

/**
 * Builds searchable text strictly from the spec BODY (inputs, computed, widgets, executionSteps) —
 * explicitly EXCLUDING `badge`, `subtitle`, and `notes` so slapping a prompt-derived title onto
 * an unrelated canned fallback can NEVER satisfy protocol, asset, or deliverable checks.
 */
function buildSpecBodySearchText(spec: GenUiAppSpec): string {
  const parts: string[] = [];
  for (const inp of spec.inputs) {
    parts.push(inp.key, inp.label, inp.unit ?? "");
  }
  for (const c of spec.computed ?? []) {
    parts.push(c.key, c.label ?? "", c.formula);
  }
  for (const w of spec.widgets) {
    if ("title" in w && typeof w.title === "string") parts.push(w.title);
    if ("label" in w && typeof w.label === "string") parts.push(w.label);
    if ("caption" in w && typeof w.caption === "string") parts.push(w.caption);
    if (w.type === "kpi-grid") {
      for (const it of w.items) parts.push(it.label, it.subtitle ?? "", it.formula);
    } else if (w.type === "alert") {
      parts.push(w.title, w.message);
    } else if (w.type === "scenario-table") {
      if (w.rowLabel) parts.push(w.rowLabel);
      for (const col of w.columns) parts.push(col.label, col.formula);
    } else if (w.type === "chart") {
      if (w.xLabel) parts.push(w.xLabel);
      if (w.referenceXLabel) parts.push(w.referenceXLabel);
      if (w.secondaryReferenceXLabel) parts.push(w.secondaryReferenceXLabel);
      for (const s of w.series) parts.push(s.key, s.label, s.formula);
    } else if (w.type === "breakdown") {
      for (const it of w.items) parts.push(it.label, it.formula);
    } else if (w.type === "strategy-cards") {
      for (const opt of w.options) parts.push(opt.name, opt.tagline, opt.poolsSummary);
    } else if (w.type === "historical-backtest") {
      parts.push(w.symbol, w.strategyLabel ?? "", w.benchmarkLabel ?? "");
    } else if (w.type === "holdings-audit") {
      for (const it of w.items) parts.push(it.symbol);
    }
  }
  for (const step of spec.executionSteps ?? []) {
    parts.push(
      step.id,
      step.protocol,
      step.action,
      step.title,
      step.subtitle ?? "",
      step.inputSymbol,
      step.outputSymbol,
      step.secondaryInputSymbol ?? "",
      step.collateralSymbol ?? "",
      step.tokenAmountUnit ?? "",
    );
  }
  return parts.join(" ");
}

function buildSpecWidgetVisibleText(spec: GenUiAppSpec): string {
  const parts: string[] = [];
  for (const w of spec.widgets) {
    if ("title" in w && typeof w.title === "string") parts.push(w.title);
    if ("label" in w && typeof w.label === "string") parts.push(w.label);
    if ("caption" in w && typeof w.caption === "string") parts.push(w.caption);
    if (w.type === "kpi-grid") {
      for (const it of w.items) parts.push(it.label, it.subtitle ?? "");
    } else if (w.type === "alert") {
      parts.push(w.title, w.message);
    } else if (w.type === "scenario-table") {
      for (const col of w.columns) parts.push(col.label);
    } else if (w.type === "chart") {
      for (const s of w.series) parts.push(s.label);
    } else if (w.type === "breakdown") {
      for (const it of w.items) parts.push(it.label);
    }
  }
  return parts.join(" ");
}

function symbolAppearsInSpecBody(
  symbol: string,
  bodySearchText: string,
  identifierKeys: string[],
): boolean {
  const clean = symbol.trim();
  if (!clean) return true;
  const escaped = escapeRegExp(clean);
  // Exact standalone token occurrence (e.g. "WIF", "JUP", "SOL/USDC", "Spot JUP", "jitoSOL")
  const standaloneRe = new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:$|[^A-Za-z0-9])`, "i");
  if (standaloneRe.test(bodySearchText)) return true;

  // CamelCase / snake_case identifier segment match (e.g. "jupCapUsd", "wifNetPnlUsd", "spotJupPct")
  // Requires uppercase / underscore / end immediately after the symbol so "jupiter" NEVER matches "jup"!
  const lowerSym = clean.toLowerCase();
  const titleSym = lowerSym.charAt(0).toUpperCase() + lowerSym.slice(1);
  const camelRe = new RegExp(
    `(?:^|_)${escapeRegExp(lowerSym)}(?=[A-Z0-9_]|$)|${escapeRegExp(titleSym)}(?=[A-Z0-9_]|$)`,
  );
  return identifierKeys.some((k) => camelRe.test(k));
}

function collectRequiredNonQuoteSymbols(intentCtx: SemanticIntentContextInput): string[] {
  if (intentCtx.primaryIntent === "wallet-surgery") {
    return [];
  }
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const clean = raw.replace(/^\$+/, "").trim();
    if (!clean) return;
    const upper = clean.toUpperCase();
    if (STABLE_OR_QUOTE_SYMBOLS.has(upper) || seen.has(upper)) return;
    seen.add(upper);
    ordered.push(clean);
  };

  add(intentCtx.primarySymbol);
  for (const s of intentCtx.secondarySymbols ?? []) {
    add(s);
  }
  for (const leg of intentCtx.params?.allocationLegs ?? []) {
    add(leg.symbol);
  }
  for (const sym of intentCtx.params?.lp?.pairSymbols ?? []) {
    add(sym);
  }

  return ordered;
}

function extractNumericLiterals(formula: string): number[] {
  const matches = formula.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  return matches.map(Number).filter(Number.isFinite);
}

function matchesNumber(
  candidates: number[],
  expected: number,
  absTol: number,
  relTol = 0.15,
): boolean {
  const tol = Math.max(absTol, Math.abs(expected) * relTol);
  return candidates.some((v) => Number.isFinite(v) && Math.abs(v - expected) <= tol);
}

function stepMatchesProtocol(
  step: {
    protocol: string;
    action: string;
    title: string;
    subtitle?: string;
    inputSymbol: string;
    outputSymbol: string;
  },
  proto: string,
  opts?: { requireKaminoSupply?: boolean },
): boolean {
  const stepProto = step.protocol.toLowerCase();
  if (stepProto === proto) {
    if (opts?.requireKaminoSupply && proto === "kamino") {
      return step.action === "supply" || step.action === "withdraw";
    }
    return true;
  }
  // For first-class executable protocols (jito, kamino, jupiter, orca, raydium, meteora),
  // require an exact protocol match on the step — NEVER let an input/output token mention
  // (e.g. `inputSymbol: "jitoSOL"` on a Kamino borrow step) falsely satisfy a missing Jito stake step!
  if (EXECUTABLE_PROTOCOLS.has(proto)) {
    return false;
  }
  const re = PROTOCOL_TEXT_PATTERNS[proto];
  const stepText = `${step.title} ${step.subtitle ?? ""}`;
  if (proto === "marinade") {
    const isStakeToMsol =
      step.action === "stake" && Boolean(re?.test(`${stepText} ${step.outputSymbol}`));
    const isJupiterMsolSwap =
      stepProto === "jupiter" &&
      step.action === "swap" &&
      /\bmsol\b/i.test(step.outputSymbol);
    return isStakeToMsol || isJupiterMsolSwap;
  }
  if (proto === "blazestake") {
    const isStakeToBsol =
      step.action === "stake" && Boolean(re?.test(`${stepText} ${step.outputSymbol}`));
    const isJupiterBsolSwap =
      stepProto === "jupiter" &&
      step.action === "swap" &&
      /\bbsol\b/i.test(step.outputSymbol);
    return isStakeToBsol || isJupiterBsolSwap;
  }
  if (proto === "marginfi" || proto === "drift") {
    return step.action === "borrow" && Boolean(re?.test(stepText));
  }
  return Boolean(re && re.test(stepText));
}

/**
 * Deterministic 5-check Prompt-to-Spec Semantic Fidelity Verifier.
 * Audits whether a generated or fallback `GenUiAppSpec` faithfully honors the user's
 * requested protocols, capital, numeric parameters, analytical outputs, and execution chain —
 * preventing false green verification badges on mismatched local fallbacks.
 */
export function verifySpecSemanticFidelity(
  intentCtx: SemanticIntentContextInput | null | undefined,
  spec: GenUiAppSpec,
  pool?: SolanaPool | null,
): SemanticFidelityResult {
  const checksTotal = 5;
  if (!intentCtx || !intentCtx.params) {
    return {
      status: "exact",
      checksPassed: checksTotal,
      checksTotal,
      missingProtocols: [],
      missingParams: [],
      missingDeliverables: [],
      issues: [],
    };
  }

  const params = intentCtx.params;
  const flags = intentCtx.flags ?? {};
  const requested = params.requestedOutputs ?? {};
  const marketCtx = buildGenUiMarketContext(pool ?? null);
  const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
  const spotPrice = marketCtx.spotPrice > 0 ? marketCtx.spotPrice : 100;
  const bodySearchText = buildSpecBodySearchText(spec);
  const widgetVisibleText = buildSpecWidgetVisibleText(spec);
  const bodyIdentifierKeys = [
    ...spec.inputs.map((inp) => inp.key),
    ...(spec.computed ?? []).map((c) => c.key),
  ];

  const failedChecks = new Set<number>();
  const missingProtocols: string[] = [];
  const missingParams: string[] = [];
  const missingDeliverables: string[] = [];
  const issues: string[] = [];

  const requiredProtocols = collectRequiredProtocols(intentCtx);
  const hasKaminoSupplyOnly =
    !flags.hasLeverageOrBorrow &&
    !params.lending &&
    Boolean(
      params.protocolSteps?.some(
        (s) => normalizeProtocolName(s.protocol) === "kamino" && s.action === "supply",
      ),
    );
  const pipelineRequested = Boolean(
    requested.executionPipeline ||
      flags.hasMultiStepExecution ||
      (params.protocolSteps && params.protocolSteps.length >= 2) ||
      (requested.expectedStepCount && requested.expectedStepCount >= 2),
  );

  // ── Check 1 (S1): Protocol Coverage & Universal Unrequested Leverage Guard ─
  for (const proto of requiredProtocols) {
    const re = PROTOCOL_TEXT_PATTERNS[proto] ?? new RegExp(`\\b${escapeRegExp(proto)}\\b`, "i");
    const presentInText = re.test(bodySearchText);
    const presentInSteps = (spec.executionSteps ?? []).some((s) =>
      stepMatchesProtocol(s, proto, { requireKaminoSupply: hasKaminoSupplyOnly }),
    );
    if (!presentInText && !presentInSteps) {
      missingProtocols.push(proto);
    }
  }
  if (missingProtocols.length > 0) {
    failedChecks.add(1);
    issues.push(
      `Missing requested protocol(s): ${missingProtocols.join(", ")}`,
    );
  }

  let unrequestedLeverageViolation = false;
  if (!flags.hasLeverageOrBorrow && !params.lending) {
    const hasUnrequestedLevInput = spec.inputs.some(
      (inp) =>
        /\b(?:leverage|leverageX|borrow(?:Apr|Rate|Usd|Pct)?|debt(?:Usd)?|ltv(?:Pct)?|liq(?:uidation)?[\s_-]*(?:threshold|ltv|price))\b/i.test(
          inp.key,
        ) ||
        /(?:đòn\s*bẩy|lãi\s*(?:suất\s*)?vay|tỷ\s*lệ\s*vay|ngưỡng\s*thanh\s*lý|\bleverage\b|\bborrow\s*(?:apr|rate|usd)\b|\bltv\b)/i.test(
          inp.label.replace(NEGATED_LEVERAGE_TEXT_RE, " "),
        ),
    );
    const hasUnrequestedDebtComputed = (spec.computed ?? []).some((c) => {
      const val = evaluated.computed[c.key];
      if (!Number.isFinite(val)) return false;
      if (/^healthFactor$/i.test(c.key)) {
        // Sentinels >= 50 (e.g. 99 for zero-debt unleveraged chains) indicate no debt
        return val > 0 && val < 50;
      }
      if (
        /^(?:debtUsd|borrowUsd|borrowedUsd|totalDebtUsd|borrowCostUsd|liquidationPrice|liqPrice|ltvPct)$/i.test(
          c.key,
        )
      ) {
        return Math.abs(val) > 0.01;
      }
      return false;
    });
    const cleanWidgetText = widgetVisibleText.replace(NEGATED_LEVERAGE_TEXT_RE, " ");
    const hasUnrequestedLevWidget =
      /(?:nợ\s*vay|borrowed\s*debt|health\s*factor|giá\s*thanh\s*lý|liq(?:uidation)?\.?\s*price|tỷ\s*lệ\s*(?:vay\s*)?ltv|collateral\s*ltv|cảnh\s*báo\s*thanh\s*lý|liquidation\s*alert|đòn\s*bẩy|\bleverage\b)/i.test(
        cleanWidgetText,
      );
    const hasUnrequestedBorrowStep = evaluated.executionSteps.some(
      (s) =>
        s.active &&
        (s.action === "borrow" ||
          (s.protocol === "kamino" && s.action !== "supply" && s.action !== "withdraw")),
    );
    if (
      hasUnrequestedLevInput ||
      hasUnrequestedDebtComputed ||
      hasUnrequestedLevWidget ||
      hasUnrequestedBorrowStep
    ) {
      unrequestedLeverageViolation = true;
      failedChecks.add(1);
      failedChecks.add(2);
      issues.push(
        "Unrequested leverage/borrow/debt contamination injected into an unleveraged strategy",
      );
    }
  }

  // ── Check 2 (S2): Capital & Principal Grounding ────────────────────────────
  let capitalMismatch = false;
  const principal = params.capital?.principal ?? null;
  if (principal && Number.isFinite(principal.amount) && principal.amount > 0) {
    if (principal.denomination === "token") {
      const expectedQty = principal.amount;
      const unitUpper = principal.unit.trim().toUpperCase();
      const priceUsed =
        params.capital?.valuationPriceUsd && params.capital.valuationPriceUsd > 0
          ? params.capital.valuationPriceUsd
          : spotPrice;
      const expectedUsd =
        params.capital?.resolvedUsd && params.capital.resolvedUsd > 0
          ? params.capital.resolvedUsd
          : expectedQty * priceUsed;

      const tokenQtyCandidates = spec.inputs
        .filter((inp) => {
          const u = (inp.unit ?? "").trim().toUpperCase();
          if (u === "$" || u === "USD" || u === "USDC" || u === "%" || u === "X" || u === "D") {
            return false;
          }
          return (
            u === unitUpper ||
            new RegExp(`\\b${unitUpper}\\b`, "i").test(`${inp.key} ${inp.label}`) ||
            /(?:qty|quantity|amount|tokens?|collateral)/i.test(inp.key)
          );
        })
        .map((inp) => inp.defaultValue);

      const usdCapCandidates: number[] = [];
      for (const inp of spec.inputs) {
        const u = (inp.unit ?? "").trim().toUpperCase();
        if (
          u === "$" ||
          u === "USD" ||
          u === "USDC" ||
          /(?:capital|equity|collateral|budget|entry|portfolio|position|principal|invest|fund|alloc|deposit|supply|total(?:Usd)?)/i.test(
            inp.key,
          )
        ) {
          usdCapCandidates.push(inp.defaultValue);
        }
      }
      for (const k of [
        "initialCollateralUsd",
        "collateralUsd0",
        "collateralUsd",
        "initialEquityUsd",
        "capitalUsd",
        "totalCapitalUsd",
        "equityUsd",
        "principalUsd",
        "investUsd",
        "investmentUsd",
        "fundUsd",
        "allocUsd",
        "depositUsd",
        "supplyUsd",
        "totalUsd",
        "amountUsd",
      ]) {
        const v = evaluated.scope[k];
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          usdCapCandidates.push(v);
        }
      }

      const qtyMatched = matchesNumber(tokenQtyCandidates, expectedQty, 0.05, 0.08);
      const usdMatched = matchesNumber(usdCapCandidates, expectedUsd, 50, 0.15);

      if (!qtyMatched && !usdMatched) {
        capitalMismatch = true;
        failedChecks.add(2);
        const label = `capital (${expectedQty} ${principal.unit} ≈ $${Math.round(expectedUsd).toLocaleString("en-US")})`;
        missingParams.push(label);
        issues.push(
          `Capital mismatch: prompt specified ${expectedQty} ${principal.unit} (~$${Math.round(expectedUsd).toLocaleString("en-US")}), but spec defaults do not match`,
        );
      }
    } else if (principal.denomination === "usd") {
      const expectedUsd =
        params.capital?.resolvedUsd && params.capital.resolvedUsd > 0
          ? params.capital.resolvedUsd
          : principal.amount;
      const usdCandidates: number[] = spec.inputs
        .filter((inp) => {
          const u = (inp.unit ?? "").trim().toUpperCase();
          return (
            u === "$" ||
            u === "USD" ||
            u === "USDC" ||
            /(?:capital|equity|collateral|budget|entry|portfolio|position|principal|invest|fund|alloc|deposit|supply|total(?:Usd)?)/i.test(
              inp.key,
            )
          );
        })
        .map((inp) => inp.defaultValue);
      for (const k of [
        "capitalUsd",
        "totalCapitalUsd",
        "initialEquityUsd",
        "equityUsd",
        "totalBudgetUsd",
        "portfolioUsd",
        "entryUsd",
        "initialCollateralUsd",
        "principalUsd",
        "investUsd",
        "investmentUsd",
        "fundUsd",
        "allocUsd",
        "depositUsd",
        "supplyUsd",
        "totalUsd",
        "amountUsd",
      ]) {
        const v = evaluated.scope[k];
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          usdCandidates.push(v);
        }
      }
      if (!matchesNumber(usdCandidates, expectedUsd, 25, 0.15)) {
        capitalMismatch = true;
        failedChecks.add(2);
        const label = `capital ($${Math.round(expectedUsd).toLocaleString("en-US")})`;
        missingParams.push(label);
        issues.push(
          `Capital mismatch: prompt specified $${Math.round(expectedUsd).toLocaleString("en-US")}, but spec defaults do not match`,
        );
      }
    }
  }

  // ── Allocation-Leg Branch Fidelity (Parallel Multi-Branch Guard) ───────────
  let allocationBranchMismatch = false;
  if (params.allocationLegs && params.allocationLegs.length >= 2) {
    const specDefinedKeys = new Set<string>([
      ...spec.inputs.map((inp) => inp.key),
      ...(spec.computed ?? []).map((c) => c.key),
    ]);
    const portfolioCapVals = [
      "principalUsd",
      "capitalUsd",
      "totalCapitalUsd",
      "initialEquityUsd",
      "equityUsd",
      "totalBudgetUsd",
      "portfolioUsd",
    ]
      .filter((k) => specDefinedKeys.has(k))
      .map((k) => evaluated.scope[k])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    const totalCapVal =
      portfolioCapVals.length > 0
        ? Math.max(...portfolioCapVals)
        : (["initialCollateralUsd", "collateralUsd0"]
            .filter((k) => specDefinedKeys.has(k))
            .map((k) => evaluated.scope[k])
            .find((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0) ?? 0);

    // (a) Reserve leg check: if prompt requested >= 10% USDC/cash reserve, verify spec models a >$0 reserve/cash buffer
    const reserveLeg = params.allocationLegs.find(
      (l) => l.kind === "reserve" && l.weightPct >= 10,
    );
    if (reserveLeg) {
      const hasReserveScopeVar = Object.entries(evaluated.scope).some(([k, v]) => {
        if (!specDefinedKeys.has(k)) return false;
        if (typeof v !== "number" || !Number.isFinite(v) || v <= 0.01) return false;
        if (/^(?:lpQuote|usdcKept|residual|borrow|debt|drop|liq|safety)/i.test(k)) return false;
        return /^(?:usdc|usdt|stable|cash|reserve|buffer|dry[_-]?powder|kamino[_-]?usdc)(?:[_-]?(?:usdc|usdt|reserve|buffer|cap|leg|alloc|budget|val|value|usd|amt|amount|pct|weight|share|supply))*$/i.test(
          k,
        );
      });
      const hasReserveStep = evaluated.executionSteps.some(
        (s) =>
          s.active &&
          s.amountUsd > 1 &&
          (s.protocol === "reserve" ||
            s.action === "hold" ||
            (s.protocol === "kamino" &&
              s.action === "supply" &&
              STABLE_OR_QUOTE_SYMBOLS.has(s.inputSymbol.trim().toUpperCase()))),
      );
      const hasReserveBreakdown = evaluated.widgets.some(
        (w) =>
          w.type === "breakdown" &&
          w.items.some(
            (it) =>
              Number.isFinite(it.value) &&
              it.value > 0.01 &&
              /(?:usdc|usdt|tiền\s*mặt|dự\s*phòng|reserve|cash|buffer|kamino)/i.test(it.label) &&
              !/(?:lp|nợ|debt|vay|borrow|ngoài\s*lp|residual)/i.test(it.label),
          ),
      );
      if (!hasReserveScopeVar && !hasReserveStep && !hasReserveBreakdown) {
        allocationBranchMismatch = true;
        failedChecks.add(2);
        failedChecks.add(4);
        missingDeliverables.push(`reserveBuffer (${reserveLeg.weightPct}% USDC)`);
        issues.push(
          `Allocation mismatch: prompt requested ${reserveLeg.weightPct}% USDC reserve buffer, but spec models $0 reserve`,
        );
      }
    }

    // (b) Anti-100%-collapse check: LP leg must NOT consume ~100% of total principal when LP weight <= 85%
    const lpLeg = params.allocationLegs.find((l) => l.kind === "lp");
    if (lpLeg && lpLeg.weightPct <= 85 && totalCapVal > 0) {
      const lpCapVal =
        ["lpCapUsd", "lpBudgetUsd", "lpPrincipalUsd", "lpUsd", "lpCapitalUsd"]
          .filter((k) => specDefinedKeys.has(k))
          .map((k) => evaluated.scope[k])
          .find((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0) ?? 0;
      if (lpCapVal > 0 && lpCapVal / totalCapVal >= 0.94) {
        allocationBranchMismatch = true;
        failedChecks.add(2);
        failedChecks.add(4);
        missingDeliverables.push(`allocationSplit (LP ${lpLeg.weightPct}%)`);
        issues.push(
          `Allocation mismatch: LP leg consumes ${Math.round((lpCapVal / totalCapVal) * 100)}% of total capital instead of ~${lpLeg.weightPct}%`,
        );
      }
    }

    // (c) Distinct branch weight sliders / partial capital-leg allocations check
    const weightSliderCount = spec.inputs.filter((inp) => {
      const isPct = inp.unit === "%" || /(?:pct|weight|share|alloc)/i.test(inp.key);
      if (!isPct) return false;
      if (
        /(?:apr|apy|ltv|liq|range|lower|upper|shock|depeg|timeInRange|swap|slippage|stopLoss|takeProfit|slPct|tpPct|fee)/i.test(
          inp.key,
        )
      ) {
        return false;
      }
      return /(?:weight|share|alloc|pct|spot|stake|lp|paxg|gold|usdc|sol|jup|nvdax|reserve|hedge|shield)/i.test(
        inp.key,
      );
    }).length;

    const partialBranchCapKeys = Object.entries(evaluated.scope).filter(([k, v]) => {
      if (!specDefinedKeys.has(k)) return false;
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0.01) return false;
      if (totalCapVal > 0 && v / totalCapVal >= 0.95) return false;
      if (
        /(?:lpBase|lpQuote|usdcKept|residual|borrow|debt|fee|yield|interest|pnl|il|friction|penalty|repay)/i.test(
          k,
        )
      ) {
        return false;
      }
      return /(?:capUsd|legCapUsd|allocUsd|budgetUsd|leg\d*Usd|branch\d*Usd|^(?:sol|jup|wif|bonk|paxg|nvdax|usdc|stake|stakedCollateral|initialCollateral|collateral|jito|reserve|reserveUsdc|spot|lp|gold|hedge)(?:Cap|Alloc|Leg|Val|Principal)?Usd)$/i.test(
        k,
      );
    }).length;

    const distinctPartialWalletSteps = evaluated.executionSteps.filter(
      (s) =>
        s.active &&
        s.amountUsd > 1 &&
        (totalCapVal <= 0 || s.amountUsd / totalCapVal < 0.95) &&
        !s.feedsLpStepId &&
        s.action !== "borrow" &&
        s.action !== "repay" &&
        s.fundingSource !== "borrowed" &&
        s.fundingSource !== "prior-step" &&
        s.fundingSource !== "lp-prep",
    ).length;

    if (
      weightSliderCount === 0 &&
      partialBranchCapKeys < 2 &&
      distinctPartialWalletSteps < 2
    ) {
      allocationBranchMismatch = true;
      failedChecks.add(2);
      failedChecks.add(4);
      missingDeliverables.push(`branchAllocations (${params.allocationLegs.length} legs)`);
      issues.push(
        `Allocation mismatch: prompt specified ${params.allocationLegs.length} parallel allocation legs, but spec models a single 100% principal without branch weights`,
      );
    }
  }

  // ── Check 3 (S3): Key Numeric Parameters Grounding ─────────────────────────
  const paramMissesBefore = missingParams.length;

  // 3a. Staking APR
  if (
    params.staking?.aprPct !== undefined &&
    Number.isFinite(params.staking.aprPct) &&
    params.staking.aprPct > 0
  ) {
    const expected = params.staking.aprPct;
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      if (/(?:jito|stake|staking|lst|msol|yield)/i.test(`${inp.key} ${inp.label}`)) {
        candidates.push(inp.defaultValue);
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:jito|stake|staking|lst|msol)/i.test(`${c.key} ${c.label ?? ""}`)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          candidates.push(lit, lit * 100);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 1.5, 0.15)) {
      missingParams.push(`stakingApr (${expected}%)`);
    }
  }

  // 3b. Lending LTV %
  if (
    params.lending?.ltvPct !== undefined &&
    Number.isFinite(params.lending.ltvPct) &&
    params.lending.ltvPct > 0
  ) {
    const expected = params.lending.ltvPct;
    const candidates: number[] = [];
    const liqLtvKeyRe = /liq(?:uidation)?[\s_-]*(?:ltv|thresh)|lltv|max[\s_-]*ltv/i;
    for (const inp of spec.inputs) {
      const text = `${inp.key} ${inp.label}`;
      if (
        /(?:ltv|loan[\s_-]*to[\s_-]*value|t[yỷ][\s_-]*l[eệ][\s_-]*vay)/i.test(text) &&
        !liqLtvKeyRe.test(text)
      ) {
        candidates.push(inp.defaultValue);
      }
    }
    for (const [k, v] of Object.entries(evaluated.scope)) {
      if (
        /ltv/i.test(k) &&
        !liqLtvKeyRe.test(k) &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v > 0
      ) {
        candidates.push(v);
      }
    }
    const debtVal =
      evaluated.scope.borrowUsd ?? evaluated.scope.debtUsd ?? evaluated.scope.borrowedUsd;
    const collVal =
      evaluated.scope.initialCollateralUsd ??
      evaluated.scope.collateralUsd0 ??
      evaluated.scope.collateralUsd;
    if (
      typeof debtVal === "number" &&
      typeof collVal === "number" &&
      debtVal > 0 &&
      collVal > 0
    ) {
      candidates.push((debtVal / collVal) * 100);
    }
    if (!matchesNumber(candidates, expected, 3, 0.1)) {
      missingParams.push(`ltvPct (${expected}%)`);
    }
  }

  // 3c. Borrow APR %
  if (
    params.lending?.borrowAprPct !== undefined &&
    Number.isFinite(params.lending.borrowAprPct) &&
    params.lending.borrowAprPct > 0
  ) {
    const expected = params.lending.borrowAprPct;
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      const text = `${inp.key} ${inp.label}`;
      if (
        /(?:borrow|debt|loan|vay|l[aã]i(?:\s+su[aấ]t)?[\s_-]*vay)/i.test(text) &&
        (Boolean(inp.unit?.includes("%")) ||
          /(?:apr|apy|rate|pct|l[aã]i)/i.test(text))
      ) {
        candidates.push(inp.defaultValue);
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:borrow|debt|interest|vay|l[aã]i)/i.test(`${c.key} ${c.label ?? ""}`)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          candidates.push(lit, lit * 100);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 1.5, 0.15)) {
      missingParams.push(`borrowApr (${expected}%)`);
    }
  }

  // 3d. Borrow Swap Split %
  if (
    params.lp?.borrowSwapToBasePct !== undefined &&
    Number.isFinite(params.lp.borrowSwapToBasePct) &&
    params.lp.borrowSwapToBasePct > 0
  ) {
    const expected = params.lp.borrowSwapToBasePct;
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      if (/(?:swap|split|convert|doi|đổi)/i.test(`${inp.key} ${inp.label}`) && inp.unit === "%") {
        candidates.push(inp.defaultValue);
      }
    }
    const borrowEv = evaluated.executionSteps.find((s) => s.active && s.action === "borrow");
    if (borrowEv && borrowEv.amountUsd > 0) {
      for (const sw of evaluated.executionSteps) {
        if (!sw.active || sw.action !== "swap") continue;
        // Include LP-prep / borrow-funded / non-PAXG swaps so multi-branch portfolios with a PAXG swap
        // don't mask the borrowed USDC -> SOL swap split.
        const outUpper = sw.outputSymbol.trim().toUpperCase();
        if (outUpper !== "PAXG" || sw.feedsLpStepId) {
          candidates.push((sw.amountUsd / borrowEv.amountUsd) * 100);
        }
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:swap|solSwap|swapToSol|lpBase)/i.test(c.key)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          candidates.push(lit, lit * 100);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 6, 0.12)) {
      missingParams.push(`swapSharePct (${expected}%)`);
    }
  }

  // 3e. CLMM LP Range (±% or asymmetric)
  const effectiveLpRange =
    params.lpRange ??
    (typeof params.lpRangeLowerPct === "number" &&
    Number.isFinite(params.lpRangeLowerPct) &&
    typeof params.lpRangeUpperPct === "number" &&
    Number.isFinite(params.lpRangeUpperPct)
      ? {
          lowerPct: Math.abs(params.lpRangeLowerPct),
          upperPct: Math.abs(params.lpRangeUpperPct),
          symmetric:
            Math.abs(Math.abs(params.lpRangeLowerPct) - Math.abs(params.lpRangeUpperPct)) <
            0.01,
        }
      : null);

  if (effectiveLpRange) {
    const expLow = Math.abs(effectiveLpRange.lowerPct);
    const expHigh = Math.abs(effectiveLpRange.upperPct);
    const lowCandidates: number[] = [];
    const highCandidates: number[] = [];
    let hasSeparateLowInput = false;
    let hasSeparateHighInput = false;

    for (const inp of spec.inputs) {
      const k = `${inp.key} ${inp.label}`;
      // Never let Time-in-Range % slider masquerade as an LP price-range bound
      if (/time[\s_-]*in[\s_-]*range|th[oờ]i[\s_-]*gian[\s_-]*trong[\s_-]*khung/i.test(k)) {
        continue;
      }
      if (
        /(?:lower|min[\s_-]*range|range[\s_-]*(?:min|low|down)|low[\s_-]*range|lp[\s_-]*low|bi[eê]n(?:\s*đ[oộ])?[\s_-]*d[uư][oớ]i|c[aậ]n[\s_-]*d[uư][oớ]i|ng[uư][oỡ]ng[\s_-]*d[uư][oớ]i)/i.test(
          k,
        )
      ) {
        hasSeparateLowInput = true;
        lowCandidates.push(Math.abs(inp.defaultValue));
      } else if (
        /(?:upper|max[\s_-]*range|range[\s_-]*(?:max|high|up)|high[\s_-]*range|lp[\s_-]*high|bi[eê]n(?:\s*đ[oộ])?[\s_-]*tr[eê]n|c[aậ]n[\s_-]*tr[eê]n|ng[uư][oỡ]ng[\s_-]*tr[eê]n)/i.test(
          k,
        )
      ) {
        hasSeparateHighInput = true;
        highCandidates.push(Math.abs(inp.defaultValue));
      } else if (/(?:range|band|khung|bi[eê]n)/i.test(k) && inp.unit === "%") {
        lowCandidates.push(Math.abs(inp.defaultValue));
        highCandidates.push(Math.abs(inp.defaultValue));
      }
    }

    const pa =
      evaluated.scope.pa ??
      evaluated.scope.lowerPrice ??
      evaluated.scope.paUsd ??
      evaluated.scope.priceLower ??
      evaluated.scope.pMin;
    const pb =
      evaluated.scope.pb ??
      evaluated.scope.upperPrice ??
      evaluated.scope.pbUsd ??
      evaluated.scope.priceUpper ??
      evaluated.scope.pMax;
    let impliedLowPct: number | null = null;
    let impliedHighPct: number | null = null;
    if (typeof pa === "number" && pa > 0 && pa < spotPrice) {
      impliedLowPct = ((spotPrice - pa) / spotPrice) * 100;
      lowCandidates.push(impliedLowPct);
    }
    if (typeof pb === "number" && pb > spotPrice) {
      impliedHighPct = ((pb - spotPrice) / spotPrice) * 100;
      highCandidates.push(impliedHighPct);
    }

    let stepLowPct: number | null = null;
    let stepHighPct: number | null = null;
    for (const st of evaluated.executionSteps) {
      if (!st.active || st.action !== "lp") continue;
      if (typeof st.rangeLowPct === "number" && Number.isFinite(st.rangeLowPct)) {
        stepLowPct = Math.abs(st.rangeLowPct);
        lowCandidates.push(stepLowPct);
      }
      if (typeof st.rangeHighPct === "number" && Number.isFinite(st.rangeHighPct)) {
        stepHighPct = Math.abs(st.rangeHighPct);
        highCandidates.push(stepHighPct);
      }
    }

    const lowOk = matchesNumber(lowCandidates, expLow, 2.5, 0.15);
    const highOk = matchesNumber(highCandidates, expHigh, 2.5, 0.15);
    const requiresAsymmetry =
      !effectiveLpRange.symmetric && Math.abs(expLow - expHigh) >= 3;
    const asymmetryPreserved =
      !requiresAsymmetry ||
      (hasSeparateLowInput && hasSeparateHighInput) ||
      (impliedLowPct !== null &&
        impliedHighPct !== null &&
        Math.abs(impliedLowPct - impliedHighPct) >= 1) ||
      (stepLowPct !== null &&
        stepHighPct !== null &&
        Math.abs(stepLowPct - stepHighPct) >= 1);

    if (!lowOk || !highOk || !asymmetryPreserved) {
      missingParams.push(
        effectiveLpRange.symmetric
          ? `lpRange (±${expLow}%)`
          : `lpRange (-${expLow}%/+${expHigh}%)`,
      );
    }
  }

  // 3f. Horizon Days
  if (
    params.horizonDays !== undefined &&
    params.horizonDays !== null &&
    Number.isFinite(params.horizonDays) &&
    params.horizonDays > 0
  ) {
    const expected = params.horizonDays;
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      const u = (inp.unit ?? "").trim().toLowerCase();
      const text = `${inp.key} ${inp.label}`;
      if (
        !u.includes("%") &&
        (/(?:th[aá]ng|months?|mos?)/i.test(u) ||
          /(?:months?|th[aá]ng)/i.test(text))
      ) {
        candidates.push(inp.defaultValue * 30);
      } else if (
        !u.includes("%") &&
        (/(?:tu[aầ]n|weeks?|wks?)/i.test(u) ||
          /(?:weeks?|tu[aầ]n)/i.test(text))
      ) {
        candidates.push(inp.defaultValue * 7);
      } else if (
        !u.includes("%") &&
        !/(?:apr|apy|rate|yield|l[aã]i)/i.test(text) &&
        (/(?:^n[aă]m$|^years?$|^yrs?$)/i.test(u) ||
          /(?:horizon|hold|term)[\s_-]*(?:years?|yrs?)/i.test(text))
      ) {
        candidates.push(inp.defaultValue * 365);
      } else if (
        u === "d" ||
        u === "day" ||
        u === "days" ||
        u === "ngày" ||
        /(?:day|days|horizon|hold|term|ng[aà]y|k[yỳ][\s_-]*h[aạ]n)/i.test(text)
      ) {
        candidates.push(inp.defaultValue);
      }
    }
    for (const [k, v] of Object.entries(evaluated.scope)) {
      if (
        /^(?:horizon|hold|term|period|sim)?_?days$/i.test(k) &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v > 0
      ) {
        candidates.push(v);
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:\/\s*(?:365|36500)\b|safeDiv\s*\([^,]+,\s*(?:365|36500)\b)/.test(c.formula)) {
        candidates.push(...extractNumericLiterals(c.formula));
      }
      if (/(?:\/\s*(?:12|1200)\b|safeDiv\s*\([^,]+,\s*(?:12|1200)\b)/.test(c.formula)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          if (lit >= 1 && lit <= 12) candidates.push(lit * 30);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 2, 0.1)) {
      missingParams.push(`horizonDays (${expected}d)`);
    }
  }

  // 3g. Stop-Loss % & Take-Profit %
  if (
    typeof params.stopLossPct === "number" &&
    Number.isFinite(params.stopLossPct) &&
    params.stopLossPct > 0
  ) {
    const expected = Math.abs(params.stopLossPct);
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      if (
        /(?:stop[\s_-]*loss|c[aắ]t[\s_-]*l[oỗ]|d[uừ]ng[\s_-]*l[oỗ]|\bsl(?:Pct|_?pct)?\b)/i.test(
          `${inp.key} ${inp.label}`,
        )
      ) {
        candidates.push(Math.abs(inp.defaultValue));
      }
    }
    for (const [k, v] of Object.entries(evaluated.scope)) {
      if (
        /(?:stop[\s_-]*loss|(?:^|_)sl(?:Pct|_?pct)?$)/i.test(k) &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v !== 0
      ) {
        candidates.push(Math.abs(v));
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:stop[\s_-]*loss|\bsl\b|slPct|spotLegRet|maxLoss|clamped)/i.test(`${c.key} ${c.label ?? ""}`)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          candidates.push(lit, lit * 100);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 2, 0.12)) {
      missingParams.push(`stopLossPct (${expected}%)`);
    }
  }

  if (
    typeof params.takeProfitPct === "number" &&
    Number.isFinite(params.takeProfitPct) &&
    params.takeProfitPct > 0
  ) {
    const expected = Math.abs(params.takeProfitPct);
    const candidates: number[] = [];
    for (const inp of spec.inputs) {
      if (
        /(?:take[\s_-]*profit|ch[oố]t[\s_-]*l[oờ]i|ch[oố]t[\s_-]*l[aã]i|\btp(?:Pct|_?pct)?\b)/i.test(
          `${inp.key} ${inp.label}`,
        )
      ) {
        candidates.push(Math.abs(inp.defaultValue));
      }
    }
    for (const [k, v] of Object.entries(evaluated.scope)) {
      if (
        /(?:take[\s_-]*profit|(?:^|_)tp(?:Pct|_?pct)?$)/i.test(k) &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v !== 0
      ) {
        candidates.push(Math.abs(v));
      }
    }
    for (const c of spec.computed ?? []) {
      if (/(?:take[\s_-]*profit|\btp\b|tpPct|spotLegRet|targetProfit|clamped)/i.test(`${c.key} ${c.label ?? ""}`)) {
        for (const lit of extractNumericLiterals(c.formula)) {
          candidates.push(lit, lit * 100);
        }
      }
    }
    if (!matchesNumber(candidates, expected, 2, 0.12)) {
      missingParams.push(`takeProfitPct (${expected}%)`);
    }
  }

  if (missingParams.length > paramMissesBefore) {
    failedChecks.add(3);
    issues.push(
      `Parameter mismatch(es): ${missingParams.slice(paramMissesBefore).join(", ")}`,
    );
  }

  // ── Check 4 (S4): Requested Analytical Deliverables & Shock Matrix ─────────
  const deliverablesBefore = missingDeliverables.length;

  // 4a. Liquidation Price (ignore negated liquidation phrases and supply-only lending specs)
  const negatedLiqRe =
    /(?:không\s*(?:bị\s*|có\s*(?:rủi\s*ro\s*)?|lo\s*)?thanh\s*lý|0\s*(?:rủi\s*ro\s*)?thanh\s*lý|\b(?:no|zero|without)\s+liquidation(?:\s+risk)?\b)/i;
  const isSupplyOnlyWithoutBorrow =
    !flags.hasLeverageOrBorrow &&
    !params.lending &&
    Boolean(params.protocolSteps?.some((s) => s.action === "supply"));
  const clausesHaveOnlyNegatedLiq = Boolean(
    params.protocolSteps?.length &&
      params.protocolSteps.some((s) => s.clauseText && negatedLiqRe.test(s.clauseText)) &&
      !params.protocolSteps.some(
        (s) =>
          s.clauseText &&
          /giá\s*thanh\s*lý|liquidation\s*price|ngưỡng\s*thanh\s*lý|thanh\s*lý/i.test(
            s.clauseText.replace(new RegExp(negatedLiqRe.source, "gi"), " "),
          ),
      ),
  );
  if (
    (requested.liquidationPrice || flags.hasLiquidationRequest) &&
    !isSupplyOnlyWithoutBorrow &&
    !clausesHaveOnlyNegatedLiq &&
    !negatedLiqRe.test(bodySearchText)
  ) {
    const liqRe =
      /liq(?:uidation)?[\s_-]*price|liqPrice|gi[aá][\s_-]*thanh[\s_-]*l[yý]/i;
    const hasLiqComputed = (spec.computed ?? []).some((c) =>
      liqRe.test(`${c.key} ${c.label ?? ""}`),
    );
    const hasLiqWidget = spec.widgets.some((w) => {
      if (w.type === "kpi-grid") {
        return w.items.some((it) => liqRe.test(`${it.label} ${it.formula}`));
      }
      if (w.type === "chart") {
        return Boolean(
          (w.referenceXLabel && liqRe.test(w.referenceXLabel)) ||
            (w.referenceXFormula && liqRe.test(w.referenceXFormula)),
        );
      }
      return false;
    });
    if (!hasLiqComputed && !hasLiqWidget) {
      missingDeliverables.push("liquidationPrice");
    }
  }

  // 4b. Net PnL
  if (requested.netPnl) {
    const pnlRe =
      /(?:net|total|shock|projected|est(?:imated)?)?[\s_-]*(?:pnl|profit|return|roi|yield|interest)|t[oổ]ng[\s_-]*pnl|l[oợ]i[\s_-]*nhu[aậ]n|l[aã]i\s*\/\s*l[oỗ]|l[aã]i[\s_-]*\d+\s*(?:ng[aà]y|d|th[aá]ng)|l[aã]i[\s_-]*(?:r[oò]ng|d[uự]\s*ki[eế]n|thu\s*đ[uư][oợ]c|nh[aậ]n\s*đ[uư][oợ]c|k[yỳ]\s*h[aạ]n)|pnl[\s_-]*(?:r[oò]ng|usd|pct)?/i;
    const hasPnl =
      (spec.computed ?? []).some((c) => pnlRe.test(`${c.key} ${c.label ?? ""}`)) ||
      spec.widgets.some((w) => {
        if (w.type === "kpi-grid") {
          return w.items.some((it) => pnlRe.test(`${it.label} ${it.formula}`));
        }
        if (w.type === "scenario-table") {
          return w.columns.some((col) => pnlRe.test(`${col.label} ${col.formula}`));
        }
        if (w.type === "chart") {
          return w.series.some((s) => pnlRe.test(`${s.key} ${s.label} ${s.formula}`));
        }
        return false;
      });
    if (!hasPnl) {
      missingDeliverables.push("netPnl");
    }
  }

  // 4c. Shock Table & Bounds
  const wantsShockTable = Boolean(
    requested.shockTable || flags.hasExplicitShockTable || params.shockRange,
  );
  if (wantsShockTable) {
    const tables = spec.widgets.filter(
      (w): w is Extract<GenUiAppSpec["widgets"][number], { type: "scenario-table" }> =>
        w.type === "scenario-table",
    );
    if (tables.length === 0) {
      missingDeliverables.push("shockTable");
    } else if (params.shockRange) {
      const targetMin = params.shockRange.minPct;
      const targetMax = params.shockRange.maxPct;
      const anyTableCoversRange = tables.some((tbl) => {
        if (tbl.rowValues.length < 2) return false;
        const isPriceAxis =
          tbl.rowLabelFormat === "price" ||
          (/price/i.test(tbl.rowVar) && !/pct|percent|shock|change|ratio/i.test(tbl.rowVar));
        const isRatioAxis =
          !isPriceAxis &&
          tbl.rowLabelFormat !== "pct" &&
          tbl.rowLabelFormat !== "pct_signed" &&
          (/ratio|mult|factor/i.test(tbl.rowVar) ||
            (tbl.rowValues.every((rv) => rv > 0 && rv <= 5) &&
              Math.min(...tbl.rowValues) < 1 &&
              Math.max(...tbl.rowValues) > 1));
        const pctRows = tbl.rowValues.map((rv) =>
          isPriceAxis
            ? ((rv - spotPrice) / spotPrice) * 100
            : isRatioAxis
              ? (rv - 1) * 100
              : rv,
        );
        const minRow = Math.min(...pctRows);
        const maxRow = Math.max(...pctRows);
        return minRow <= targetMin + 5 && maxRow >= targetMax - 5;
      });
      if (!anyTableCoversRange) {
        missingDeliverables.push(
          `shockTableRange (${targetMin}%..+${targetMax}%)`,
        );
      }
    }
  }

  // 4d. Required Non-Quote Target Symbols (checked strictly in spec BODY, never just badge/subtitle)
  let missingTargetAsset = false;
  const requiredAssets = collectRequiredNonQuoteSymbols(intentCtx);
  const missingAssets = requiredAssets.filter(
    (sym) => !symbolAppearsInSpecBody(sym, bodySearchText, bodyIdentifierKeys),
  );
  if (missingAssets.length > 0) {
    missingTargetAsset = true;
    for (const sym of missingAssets) {
      missingDeliverables.push(`asset:${sym}`);
    }
    issues.push(
      `Missing requested target asset(s) in spec body: ${missingAssets.join(", ")}`,
    );
  }

  if (missingDeliverables.length > deliverablesBefore) {
    failedChecks.add(4);
    if (missingAssets.length === 0) {
      issues.push(
        `Missing requested deliverable(s): ${missingDeliverables.slice(deliverablesBefore).join(", ")}`,
      );
    } else {
      const nonAssetDeliverables = missingDeliverables
        .slice(deliverablesBefore)
        .filter((d) => !d.startsWith("asset:"));
      if (nonAssetDeliverables.length > 0) {
        issues.push(
          `Missing requested deliverable(s): ${nonAssetDeliverables.join(", ")}`,
        );
      }
    }
  }

  // ── Check 5 (S5): Execution Pipeline Completeness & Token Semantics ────────
  let pipelineSevereFailure = false;
  if (pipelineRequested) {
    const specStepById = new Map((spec.executionSteps ?? []).map((st) => [st.id, st]));
    const conditionalEdgeTargets = new Set(
      (spec.executionEdges ?? [])
        .filter((e) => e.kind === "conditional")
        .map((e) => e.to),
    );
    // Conditional trigger steps (e.g. repay Kamino if SOL <= -25%, TP/SL exits) are intentionally
    // inactive at default 0% shock — count them as valid pipeline steps alongside active steps.
    const activeSteps = evaluated.executionSteps.filter((s) => {
      if (s.active) return true;
      const rawStep = specStepById.get(s.id);
      if (!rawStep) return false;
      const isConditionalAction =
        s.action === "repay" ||
        conditionalEdgeTargets.has(s.id) ||
        Boolean(
          rawStep.conditionFormula &&
            /(?:shock|simPrice|spotPrice|drop|ltv|healthFactor|repay|tp\d*|sl\b|stopLoss|takeProfit)/i.test(
              rawStep.conditionFormula,
            ),
        );
      return isConditionalAction;
    });
    const requiredStepCount = Math.max(
      1,
      requested.expectedStepCount ?? 0,
      params.protocolSteps?.length ?? 0,
    );

    if (activeSteps.length === 0) {
      failedChecks.add(5);
      pipelineSevereFailure = true;
      missingDeliverables.push(`executionSteps (expected ${requiredStepCount}, got 0)`);
      issues.push(
        `Missing execution pipeline: expected ${requiredStepCount} linked step(s), got 0`,
      );
    } else {
      if (activeSteps.length < requiredStepCount) {
        failedChecks.add(5);
        if (requiredStepCount >= 2) {
          pipelineSevereFailure = true;
        }
        missingDeliverables.push(
          `executionSteps (expected >= ${requiredStepCount}, got ${activeSteps.length})`,
        );
        issues.push(
          `Incomplete execution pipeline: expected at least ${requiredStepCount} active steps, got ${activeSteps.length}`,
        );
      }

      // Verify ALL explicitly requested protocols in the chain appear in active executionSteps
      const missingStepProtocols: string[] = [];
      for (const proto of requiredProtocols) {
        const found = activeSteps.some((s) =>
          stepMatchesProtocol(s, proto, { requireKaminoSupply: hasKaminoSupplyOnly }),
        );
        if (!found) {
          missingStepProtocols.push(proto);
          if (!missingProtocols.includes(proto)) {
            missingProtocols.push(proto);
          }
        }
      }
      if (missingStepProtocols.length > 0) {
        failedChecks.add(5);
        pipelineSevereFailure = true;
        issues.push(
          `Execution steps missing protocol(s): ${missingStepProtocols.join(", ")}`,
        );
      }

      // Verify zero degenerate identical-token transfers on swap / stake / borrow
      const selfTransfers = activeSteps.filter(
        (s) =>
          (s.action === "swap" || s.action === "stake" || s.action === "borrow") &&
          s.inputSymbol.trim().toUpperCase() === s.outputSymbol.trim().toUpperCase(),
      );
      if (selfTransfers.length > 0) {
        failedChecks.add(5);
        pipelineSevereFailure = true;
        issues.push(
          `Degenerate execution step token pair(s): ${selfTransfers.map((s) => `${s.id} (${s.inputSymbol}→${s.outputSymbol})`).join(", ")}`,
        );
      }
    }
  }

  const checksPassed = Math.max(0, checksTotal - failedChecks.size);
  const dedupedIssues = Array.from(new Set(issues)).slice(0, 10);

  let status: SemanticFidelityStatus;
  if (
    missingProtocols.length > 0 ||
    unrequestedLeverageViolation ||
    allocationBranchMismatch ||
    missingTargetAsset ||
    capitalMismatch ||
    pipelineSevereFailure ||
    checksPassed <= 2
  ) {
    status = "mismatch";
  } else if (checksPassed === checksTotal && dedupedIssues.length === 0) {
    status = "exact";
  } else {
    status = "partial";
  }

  return {
    status,
    checksPassed,
    checksTotal,
    missingProtocols,
    missingParams,
    missingDeliverables,
    issues: dedupedIssues,
  };
}
