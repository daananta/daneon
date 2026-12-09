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
      kind: "spot" | "lp" | "hedge" | "reserve";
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
  kamino: "kamino",
  marginfi: "marginfi",
  drift: "drift",
  jupiter: "jupiter",
  jup: "jupiter",
  orca: "orca",
  whirlpool: "orca",
  raydium: "raydium",
  meteora: "meteora",
  dlmm: "meteora",
};

const PROTOCOL_TEXT_PATTERNS: Record<string, RegExp> = {
  jito: /\bjito(?:sol)?\b/i,
  marinade: /\b(?:marinade|msol)\b/i,
  kamino: /\bkamino\b/i,
  marginfi: /\bmarginfi\b/i,
  drift: /\bdrift\b/i,
  jupiter: /\b(?:jupiter|jup)\b/i,
  orca: /\b(?:orca|whirlpool)\b/i,
  raydium: /\braydium\b/i,
  meteora: /\b(?:meteora|dlmm)\b/i,
};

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

function buildSpecSearchText(spec: GenUiAppSpec): string {
  const parts: string[] = [spec.badge, spec.subtitle, spec.notes ?? ""];
  for (const inp of spec.inputs) {
    parts.push(inp.key, inp.label, inp.unit ?? "");
  }
  for (const c of spec.computed ?? []) {
    parts.push(c.key, c.label ?? "", c.formula);
  }
  for (const w of spec.widgets) {
    if ("title" in w && typeof w.title === "string") parts.push(w.title);
    if ("label" in w && typeof w.label === "string") parts.push(w.label);
    if (w.type === "kpi-grid") {
      for (const it of w.items) parts.push(it.label, it.subtitle ?? "", it.formula);
    } else if (w.type === "alert") {
      parts.push(w.title, w.message);
    } else if (w.type === "scenario-table") {
      for (const col of w.columns) parts.push(col.label, col.formula);
    } else if (w.type === "chart") {
      for (const s of w.series) parts.push(s.key, s.label, s.formula);
    } else if (w.type === "breakdown") {
      for (const it of w.items) parts.push(it.label, it.formula);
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
    );
  }
  return parts.join(" ");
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
): boolean {
  const stepProto = step.protocol.toLowerCase();
  if (stepProto === proto) return true;
  // For first-class executable protocols (jito, kamino, jupiter, orca, raydium, meteora),
  // require an exact protocol match on the step — NEVER let an input/output token mention
  // (e.g. `inputSymbol: "jitoSOL"` on a Kamino borrow step) falsely satisfy a missing Jito stake step!
  if (EXECUTABLE_PROTOCOLS.has(proto)) {
    return false;
  }
  const re = PROTOCOL_TEXT_PATTERNS[proto];
  const stepText = `${step.title} ${step.subtitle ?? ""}`;
  if (proto === "marinade") {
    return step.action === "stake" && Boolean(re?.test(`${stepText} ${step.outputSymbol}`));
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
  const specText = buildSpecSearchText(spec);

  const failedChecks = new Set<number>();
  const missingProtocols: string[] = [];
  const missingParams: string[] = [];
  const missingDeliverables: string[] = [];
  const issues: string[] = [];

  const requiredProtocols = collectRequiredProtocols(intentCtx);
  const pipelineRequested = Boolean(
    requested.executionPipeline ||
      flags.hasMultiStepExecution ||
      (params.protocolSteps && params.protocolSteps.length >= 2) ||
      (requested.expectedStepCount && requested.expectedStepCount >= 2),
  );

  // ── Check 1 (S1): Protocol Coverage & Unrequested Leverage Guard ───────────
  for (const proto of requiredProtocols) {
    const re = PROTOCOL_TEXT_PATTERNS[proto] ?? new RegExp(`\\b${proto}\\b`, "i");
    const presentInText = re.test(specText);
    const presentInSteps = (spec.executionSteps ?? []).some((s) =>
      stepMatchesProtocol(s, proto),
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
  if (
    flags.isPureUnleveragedClmmLp === true &&
    !flags.hasLeverageOrBorrow &&
    !params.lending
  ) {
    const hasUnrequestedLevInput = spec.inputs.some((inp) =>
      /\b(?:leverage|leverageX|borrow(?:Apr|Rate|Usd)?|ltv(?:Pct)?|liq(?:uidation)?[\s_-]*threshold)\b/i.test(
        inp.key,
      ),
    );
    const hasUnrequestedBorrowStep = evaluated.executionSteps.some(
      (s) =>
        s.active &&
        (s.action === "borrow" ||
          (s.protocol === "kamino" && s.action !== "supply" && s.action !== "withdraw")),
    );
    if (hasUnrequestedLevInput || hasUnrequestedBorrowStep) {
      unrequestedLeverageViolation = true;
      failedChecks.add(1);
      issues.push(
        "Unrequested leverage/borrow template injected into an unleveraged CLMM LP prompt",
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
    const swapEv = evaluated.executionSteps.find((s) => s.active && s.action === "swap");
    if (borrowEv && swapEv && borrowEv.amountUsd > 0) {
      candidates.push((swapEv.amountUsd / borrowEv.amountUsd) * 100);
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
    !negatedLiqRe.test(specText)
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

  if (missingDeliverables.length > deliverablesBefore) {
    failedChecks.add(4);
    issues.push(
      `Missing requested deliverable(s): ${missingDeliverables.slice(deliverablesBefore).join(", ")}`,
    );
  }

  // ── Check 5 (S5): Execution Pipeline Completeness & Token Semantics ────────
  let pipelineSevereFailure = false;
  if (pipelineRequested) {
    const activeSteps = evaluated.executionSteps.filter((s) => s.active);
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
        const found = activeSteps.some((s) => stepMatchesProtocol(s, proto));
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
