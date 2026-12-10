import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
  validateGenUiSpec,
  type EvaluatedGenUiApp,
  type GenUiAppSpec,
  type GenUiMathAudit,
  type GenUiValueFormat,
  type GenUiWidgetSpec,
} from "@/lib/genui-engine";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import type { SolanaPool } from "@/lib/types";

export type { GenUiMathAudit };

export interface VerifyMathOptions {
  expectedSlippagePct?: number | null;
}

const MAX_ABS_VALUE = 1e15;
const PCT_INPUT_NAME_RE =
  /(?:apr|apy|pct|percent|rate|ltv|shock|slippage|weight|discount|drop|roi|tp|sl)$/i;
const PCT_TARGET_NAME_RE =
  /(?:apr|apy|pct|percent|ltv|roi|bps)$/i;
const HEALTH_FACTOR_RE = /health[\s_-]*factor|^hf$/i;
const IL_VAR_RE = /^(?:il|impermanent[_-]?loss)(?:[_-]?(?:usd|pct|percent|ratio))?$/i;
const IL_LABEL_RE = /impermanent\s*loss|\bil\b/i;
const SWEEP_INPUT_RE =
  /^(?:shock|price[_-]?shock|price[_-]?change|sol[_-]?shock|sim[_-]?price|target[_-]?price|future[_-]?price|end[_-]?price|price[_-]?ratio)/i;
const RANGE_SLIDER_RE =
  /^(?:range(?:[_-]?pct|[_-]?width)?|lower[_-]?range(?:[_-]?pct)?|upper[_-]?range(?:[_-]?pct)?|band(?:[_-]?pct|[_-]?width)?|range[_-]?(?:min|max)(?:[_-]?pct)?)$/i;
const EFF_APR_VAR_RE =
  /^(?:eff(?:ective)?[_-]?(?:fee[_-]?)?apr(?:[_-]?pct)?|lp[_-]?apr[_-]?eff|effective[_-]?apy)$/i;
const LP_FEE_VAR_RE =
  /^(?:lp[_-]?fees?(?:[_-]?usd)?|fee[_-]?income(?:[_-]?usd)?|expected[_-]?fees?(?:[_-]?usd)?|gross[_-]?fees?(?:[_-]?usd)?)$/i;
const BASE_APR_SLIDER_RE = /^(?:base[_-]?apr|pool[_-]?apr)(?:[_-]?pct)?$/i;
const CAPITAL_SLIDER_RE = /^(?:capital|entry|position|equity|total[_-]?budget|portfolio)(?:[_-]?usd)?$/i;
const HORIZON_SLIDER_RE = /^(?:horizon|hold|holding)[_-]?days$/i;
const SLIPPAGE_VAR_RE = /^(?:slippage[_-]?cost|slippage)(?:[_-]?usd)?$/i;
const AGGREGATE_BREAKDOWN_LABEL_RE =
  /(?:^|[\s(])(?:lp\s*ròng|lãi\/?lỗ\s*ròng|kết\s*quả\s*ròng|ròng|tổng\s*cộng|tổng\s*(?:giá\s*trị|lãi|lỗ|vốn|pnl)|net\s*(?:pnl|profit|equity|value|return|lp|carry|yield)|total\s*(?:value|pnl|equity|return|lp))(?:$|[\s):])/i;
const AGGREGATE_BREAKDOWN_FORMULA_RE =
  /^(?:lpNetPnl|netPnl|netProfit|netEquity|lpTotal|totalValue|totalEquity|lpVsHodl|hedgedValueUsd|exitValueUsd)/i;
const STABLE_STEP_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USD"]);
const STEP_TOKEN_QTY_VAR_RE =
  /(?:qty|quantity|tokens?|units?|sol(?:Qty|Sold|ToSell|Amount|Units?|Tokens?)|(?:tp\d*|sell|buy|stake|trim)[a-zA-Z0-9_]*Sol\b)/i;
const STEP_USD_NOTIONAL_RE =
  /(?:usd|dollar|notional|capital|equity|budget|value|val\b|cost|proceeds|borrow|debt|collateralUsd|legUsd|allocUsd)/i;
const STEP_PRICE_MULT_RE =
  /(?:\*\s*(?:[a-zA-Z0-9_]*(?:price|spotPrice|tp\d*Price|slPrice|entryPrice|exitPrice|targetPrice|simPrice|avgPrice|markPrice)|tp\d+)\b|\b(?:[a-zA-Z0-9_]*(?:price|spotPrice|tp\d*Price|slPrice|entryPrice|exitPrice|targetPrice|simPrice|avgPrice|markPrice)|tp\d+)\s*\*)/i;

type ExtendedStepFundingSource = "wallet" | "prior-step" | "borrowed" | "lp-prep";

interface ExtendedExecutionStepFields {
  fundingSource?: ExtendedStepFundingSource;
  dependsOnStepId?: string;
  dependsOnStepIds?: string[];
  tokenAmountFormula?: string;
  tokenAmountUnit?: string;
  collateralAmountFormula?: string;
  collateralSymbol?: string;
  secondaryInputSymbol?: string;
  secondaryInputMint?: string;
}

interface FormulaRecord {
  label: string;
  formula: string;
  targetIsPct: boolean;
  sweepVar?: string;
}

function collectSpecFormulas(spec: GenUiAppSpec): FormulaRecord[] {
  const out: FormulaRecord[] = [];
  for (const c of spec.computed ?? []) {
    out.push({
      label: `computed.${c.key}`,
      formula: c.formula,
      targetIsPct: PCT_TARGET_NAME_RE.test(c.key),
    });
  }
  for (const w of spec.widgets) {
    if (w.type === "kpi-grid") {
      for (const it of w.items) {
        out.push({
          label: `kpi.${it.label}`,
          formula: it.formula,
          targetIsPct: it.format === "pct" || it.format === "pct_signed",
        });
        if (it.toneFormula) {
          out.push({
            label: `kpi.${it.label}.tone`,
            formula: it.toneFormula,
            targetIsPct: false,
          });
        }
      }
    } else if (w.type === "alert") {
      out.push({
        label: `alert.${w.title}`,
        formula: w.conditionFormula,
        targetIsPct: false,
      });
      if (w.metricFormula) {
        out.push({
          label: `alert.${w.title}.metric`,
          formula: w.metricFormula,
          targetIsPct: w.metricFormat === "pct" || w.metricFormat === "pct_signed",
        });
      }
    } else if (w.type === "gauge") {
      out.push({
        label: `gauge.${w.label}`,
        formula: w.valueFormula,
        targetIsPct: w.format === "pct" || w.format === "pct_signed",
      });
    } else if (w.type === "scenario-table") {
      for (const col of w.columns) {
        out.push({
          label: `table.${w.title}.${col.label}`,
          formula: col.formula,
          targetIsPct: col.format === "pct" || col.format === "pct_signed",
          sweepVar: w.rowVar,
        });
      }
    } else if (w.type === "chart") {
      for (const s of w.series) {
        out.push({
          label: `chart.${w.title}.${s.key}`,
          formula: s.formula,
          targetIsPct: w.yFormat === "pct" || w.yFormat === "pct_signed",
          sweepVar: w.xVar,
        });
      }
    } else if (w.type === "breakdown") {
      for (const it of w.items) {
        out.push({
          label: `breakdown.${w.title}.${it.label}`,
          formula: it.formula,
          targetIsPct: it.format === "pct" || it.format === "pct_signed",
        });
      }
    } else if (w.type === "strategy-cards") {
      for (const opt of w.options) {
        out.push(
          { label: `strategy.${opt.id}.lpWeight`, formula: opt.lpWeightFormula, targetIsPct: true },
          { label: `strategy.${opt.id}.goldWeight`, formula: opt.goldWeightFormula, targetIsPct: true },
          { label: `strategy.${opt.id}.usdcWeight`, formula: opt.usdcWeightFormula, targetIsPct: true },
          { label: `strategy.${opt.id}.expectedYieldUsd`, formula: opt.expectedYieldUsdFormula, targetIsPct: false },
          { label: `strategy.${opt.id}.effectiveApr`, formula: opt.effectiveAprFormula, targetIsPct: true },
          { label: `strategy.${opt.id}.crashLossUsd`, formula: opt.crashLossUsdFormula, targetIsPct: false },
          { label: `strategy.${opt.id}.withinBudget`, formula: opt.withinBudgetFormula, targetIsPct: false },
          { label: `strategy.${opt.id}.swapAmountUsd`, formula: opt.swapAmountUsdFormula, targetIsPct: false },
        );
      }
    }
  }
  for (const step of spec.executionSteps ?? []) {
    out.push({
      label: `exec.${step.id}.amount`,
      formula: step.amountFormula,
      targetIsPct: false,
    });
    if (step.rangeLowFormula) {
      out.push({
        label: `exec.${step.id}.rangeLow`,
        formula: step.rangeLowFormula,
        targetIsPct: true,
      });
    }
    if (step.rangeHighFormula) {
      out.push({
        label: `exec.${step.id}.rangeHigh`,
        formula: step.rangeHighFormula,
        targetIsPct: true,
      });
    }
    if (step.conditionFormula) {
      out.push({
        label: `exec.${step.id}.condition`,
        formula: step.conditionFormula,
        targetIsPct: false,
      });
    }
    const extStep = step as typeof step & ExtendedExecutionStepFields;
    if (extStep.tokenAmountFormula) {
      out.push({
        label: `exec.${step.id}.tokenAmount`,
        formula: extStep.tokenAmountFormula,
        targetIsPct: false,
      });
    }
    if (extStep.collateralAmountFormula) {
      out.push({
        label: `exec.${step.id}.collateralAmount`,
        formula: extStep.collateralAmountFormula,
        targetIsPct: false,
      });
    }
  }
  return out;
}

function buildBoundaryInputVectors(
  spec: GenUiAppSpec,
): Array<{ name: string; values: Record<string, number> }> {
  const defaults: Record<string, number> = {};
  const allMin: Record<string, number> = {};
  const allMax: Record<string, number> = {};
  for (const inp of spec.inputs) {
    defaults[inp.key] = inp.defaultValue;
    allMin[inp.key] = inp.min;
    allMax[inp.key] = inp.max;
  }

  const vectors: Array<{ name: string; values: Record<string, number> }> = [
    { name: "defaults", values: defaults },
  ];
  if (spec.inputs.length > 0) {
    vectors.push({ name: "all-min", values: allMin });
    vectors.push({ name: "all-max", values: allMax });
    for (const inp of spec.inputs) {
      if (inp.min !== inp.defaultValue) {
        vectors.push({
          name: `${inp.key}=min(${inp.min})`,
          values: { ...defaults, [inp.key]: inp.min },
        });
      }
      if (inp.max !== inp.defaultValue) {
        vectors.push({
          name: `${inp.key}=max(${inp.max})`,
          values: { ...defaults, [inp.key]: inp.max },
        });
      }
    }
  }
  return vectors;
}

/**
 * Extracts raw denominator sub-expressions after `/` or `%` (ignoring `safeDiv`/`pct` calls).
 */
function extractRawDivisors(expr: string): string[] {
  const divisors: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === "/" || ch === "%") {
      let j = i + 1;
      while (j < expr.length && expr[j] <= " ") j += 1;
      if (j >= expr.length) break;

      if (expr[j] === "(") {
        let depth = 1;
        let k = j + 1;
        while (k < expr.length && depth > 0) {
          if (expr[k] === "(") depth += 1;
          else if (expr[k] === ")") depth -= 1;
          k += 1;
        }
        divisors.push(expr.slice(j, k));
        i = k;
        continue;
      }

      const rest = expr.slice(j);
      const callM = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/.exec(rest);
      if (callM) {
        let depth = 1;
        let k = j + callM[0].length;
        while (k < expr.length && depth > 0) {
          if (expr[k] === "(") depth += 1;
          else if (expr[k] === ")") depth -= 1;
          k += 1;
        }
        divisors.push(expr.slice(j, k));
        i = k;
        continue;
      }

      const atomM = /^-?(?:\d+(?:\.\d+)?|[a-zA-Z_][a-zA-Z0-9_]*)/.exec(rest);
      if (atomM) {
        divisors.push(atomM[0]);
        i = j + atomM[0].length;
        continue;
      }
    }
    i += 1;
  }
  return divisors;
}

/**
 * Checks for raw non-finite domain calls (`sqrt(<0)`, `log(<=0)`, `exp(>700)`, `pow(overflow)`).
 */
function detectDomainOverflowIssues(
  formula: string,
  scope: Record<string, number>,
): string | null {
  const fnRe = /\b(sqrt|log|exp|pow)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(formula)) !== null) {
    const fn = m[1];
    let depth = 1;
    let k = m.index + m[0].length;
    const args: string[] = [];
    let argStart = k;
    while (k < formula.length && depth > 0) {
      if (formula[k] === "(") depth += 1;
      else if (formula[k] === ")") {
        depth -= 1;
        if (depth === 0) args.push(formula.slice(argStart, k).trim());
      } else if (formula[k] === "," && depth === 1) {
        args.push(formula.slice(argStart, k).trim());
        argStart = k + 1;
      }
      k += 1;
    }

    if (fn === "sqrt" && args[0]) {
      const argRes = evaluateSafeFormula(args[0], scope);
      if (argRes.ok && argRes.value < -1e-9) {
        return `sqrt() receives negative argument (${argRes.value.toFixed(2)})`;
      }
    } else if (fn === "log" && args[0]) {
      const argRes = evaluateSafeFormula(args[0], scope);
      if (argRes.ok && argRes.value <= 0) {
        return `log() receives non-positive argument (${argRes.value.toFixed(2)})`;
      }
    } else if (fn === "exp" && args[0]) {
      const argRes = evaluateSafeFormula(args[0], scope);
      if (argRes.ok && !Number.isFinite(Math.exp(argRes.value))) {
        return `exp(${argRes.value}) overflows to Infinity`;
      }
    } else if (fn === "pow" && args[0] && args[1]) {
      const base = evaluateSafeFormula(args[0], scope);
      const exp = evaluateSafeFormula(args[1], scope);
      if (base.ok && exp.ok) {
        const raw = Math.pow(base.value, exp.value);
        if (!Number.isFinite(raw)) {
          return `pow(${base.value}, ${exp.value}) produces non-finite result`;
        }
      }
    }
  }
  return null;
}

export interface SplitIssues {
  hardErrors: string[];
  softWarnings: string[];
}

const PORTFOLIO_PRINCIPAL_KEYS = [
  "principalUsd",
  "capitalUsd",
  "totalCapitalUsd",
  "totalCapital",
  "initialEquityUsd",
  "totalBudgetUsd",
  "portfolioUsd",
  "entryUsd",
  "equityUsd",
  "capital",
  "budgetUsd",
  "amountUsd",
] as const;

const SINGLE_LEG_COLLATERAL_KEYS = [
  "initialCollateralUsd",
  "collateralUsd0",
] as const;

/**
 * Resolves total portfolio principal USD.
 * Always prioritizes portfolio-level principal variables (`principalUsd`, `capitalUsd`,
 * `initialEquityUsd`, ...) over single-branch collateral (`initialCollateralUsd`), so
 * multi-branch portfolios (e.g. $20k total with $10k Branch-1 collateral + $6k PAXG + $4k USDC)
 * are never compared against a single branch's collateral cap.
 */
function resolveTotalPortfolioEquityUsd(
  scope: Record<string, number>,
  marketCtx: Record<string, number>,
): number {
  let portfolioMax = 0;
  for (const key of PORTFOLIO_PRINCIPAL_KEYS) {
    const val = scope[key];
    if (typeof val === "number" && Number.isFinite(val) && val > portfolioMax) {
      portfolioMax = val;
    }
  }
  if (portfolioMax > 0) return portfolioMax;

  for (const key of SINGLE_LEG_COLLATERAL_KEYS) {
    const val = scope[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return val;
    }
  }

  if (marketCtx.spotPrice > 0) {
    for (const qtyKey of ["solQty", "collateralQty", "tokenQty", "solAmount"]) {
      const qty = scope[qtyKey];
      if (typeof qty === "number" && Number.isFinite(qty) && qty > 0) {
        return qty * marketCtx.spotPrice;
      }
    }
  }
  return 0;
}

const NON_PCT_EXPLICIT_UNITS = new Set([
  "$",
  "USD",
  "USDC",
  "USDT",
  "VND",
  "SOL",
  "JITOSOL",
  "MSOL",
  "BSOL",
  "PAXG",
  "D",
  "DAY",
  "DAYS",
  "NGÀY",
  "YR",
  "YRS",
  "YEAR",
  "YEARS",
  "X",
]);

function detectPctScaleTraps(spec: GenUiAppSpec, formulas: FormulaRecord[]): string[] {
  const issues: string[] = [];
  const pctInputKeys = new Set<string>();

  for (const inp of spec.inputs) {
    const unitUpper = (inp.unit ?? "").trim().toUpperCase();
    const isPctUnit = Boolean(inp.unit && inp.unit.includes("%"));
    const hasExplicitNonPctUnit = unitUpper.length > 0 && !isPctUnit && NON_PCT_EXPLICIT_UNITS.has(unitUpper);
    const isPctName = !hasExplicitNonPctUnit && (PCT_INPUT_NAME_RE.test(inp.key) || inp.label.includes("%"));
    if ((isPctUnit || isPctName) && inp.max > 1.5) {
      pctInputKeys.add(inp.key);
    }
  }

  if (pctInputKeys.size === 0) return issues;

  // Detect computed weight-sum denominators (e.g. `totalW = max(spotPct + lpPct + paxgPct, 1)`)
  // Dividing by a sum of percentage weights (e.g. `capitalUsd * spotPct / totalW` or `safeDiv(spotPct, totalW)`)
  // already normalizes the 0..100 scale cleanly without needing a literal `/ 100`.
  const pctWeightSumDenomKeys = new Set<string>();
  for (const c of spec.computed ?? []) {
    let pctRefsInFormula = 0;
    for (const pk of pctInputKeys) {
      if (new RegExp(`\\b${pk}\\b`).test(c.formula)) {
        pctRefsInFormula += 1;
      }
    }
    const looksLikeWeightSumName =
      /(?:sum|total|denom|norm)/i.test(c.key) ||
      /(?:^wSum$|^totalW$|^weightSum$|^pctSum$|^totalPct$|^totalWeight$)/i.test(c.key);
    if (
      (pctRefsInFormula >= 2 || (pctRefsInFormula >= 1 && /\b100\b/.test(c.formula))) &&
      looksLikeWeightSumName &&
      !/\//.test(c.formula)
    ) {
      pctWeightSumDenomKeys.add(c.key);
    }
  }

  for (const rec of formulas) {
    const expr = rec.formula;
    let hasPctScaling =
      /\/\s*\(?\s*(?:(?:\d+(?:\.\d+)?\s*\*\s*)?(?:100|1200|36500|10000)|(?:100|1200|36500|10000)\s*\*\s*\d+(?:\.\d+)?)\b|\*\s*0\.0(?:1|0\d*)\b/.test(
        expr,
      ) ||
      /safeDiv\s*\([^,]+,\s*(?:max\s*\(\s*)?(?:(?:\d+(?:\.\d+)?\s*\*\s*)?(?:100|1200|36500|10000)|(?:100|1200|36500|10000)\s*\*\s*\d+(?:\.\d+)?)\b/.test(
        expr,
      );
    if (!hasPctScaling && pctWeightSumDenomKeys.size > 0) {
      for (const dk of pctWeightSumDenomKeys) {
        if (
          new RegExp(`\\/\\s*(?:max\\s*\\(\\s*)?${dk}\\b`).test(expr) ||
          new RegExp(`safeDiv\\s*\\([^,]+,\\s*(?:max\\s*\\(\\s*)?${dk}\\b`).test(expr)
        ) {
          hasPctScaling = true;
          break;
        }
      }
    }

    for (const pctKey of pctInputKeys) {
      const idRe = new RegExp(`\\b${pctKey}\\b`);
      if (!idRe.test(expr)) continue;

      // Trap A: Compounding / growth factor `1 + pctVar` or `1 - pctVar` without `/ 100`, `* 0.01`,
      // or a dimensionless `% / %` ratio (e.g. `1 - ltvPct / liqThresholdPct` or `1 - ltvPct / 80`)
      const growthTrapRe = new RegExp(
        `\\b1\\s*[+-]\\s*${pctKey}\\b(?!\\s*(?:\\/\\s*(?:(?:100|1200|36500|10000|[5-9]\\d|[1-9]\\d{2,})\\b|max\\s*\\(|\\(?\\s*[a-zA-Z_][a-zA-Z0-9_]*(?:pct|percent|ltv|threshold|lltv|rate|apr|apy|weight|share|sum|total|denom|norm)[a-zA-Z0-9_]*\\b)|\\*\\s*0\\.0(?:1|0\\d*)\\b))`,
        "i",
      );
      if (growthTrapRe.test(expr)) {
        // Also exempt division by any declared pctInputKey (e.g. `1 - ltv / maxLtv`)
        const divByPctKeyRe = new RegExp(`\\b1\\s*[+-]\\s*${pctKey}\\s*\\/\\s*\\(?\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\b`);
        const divMatch = divByPctKeyRe.exec(expr);
        const isDimensionlessPctRatio = Boolean(divMatch && pctInputKeys.has(divMatch[1]));
        if (!isDimensionlessPctRatio) {
          issues.push(
            `%-scale trap in ${rec.label}: '${pctKey}' (0..100%) used in '1 +/- ${pctKey}' without '/ 100' ("${expr}")`,
          );
          continue;
        }
      }

      // Trap B: Direct multiplication with a non-percentage target without `/ 100`, `safeDiv(..., 100)`,
      // numerator `* 100` cancellation inside `safeDiv`, or weight-sum normalization (computed or inline)
      if (!rec.targetIsPct) {
        const mulTrapRe = new RegExp(
          `(?:\\*\\s*${pctKey}\\b|\\b${pctKey}\\s*\\*)`,
        );
        const hasSafeDivHundredCancel = new RegExp(
          `safeDiv\\s*\\([^,]*\\*\\s*100\\b[^,]*,[^)]*\\b${pctKey}\\b`,
        ).test(expr);
        const hasInlineWeightDenom =
          new RegExp(`safeDiv\\s*\\([^,]+,\\s*[^)]*\\b${pctKey}\\b`).test(expr) ||
          new RegExp(`\\/\\s*(?:max\\s*)?\\([^)]*\\b${pctKey}\\b`).test(expr);
        if (mulTrapRe.test(expr) && !hasPctScaling && !hasSafeDivHundredCancel && !hasInlineWeightDenom) {
          issues.push(
            `%-scale trap in ${rec.label}: '${pctKey}' (0..100%) multiplied without '/ 100' ("${expr}")`,
          );
        }
      }
    }
  }

  return issues;
}

function isUsdBreakdownFormat(fmt: GenUiValueFormat): boolean {
  return fmt === "usd" || fmt === "usd_signed" || fmt === "price";
}

function detectMixedBreakdownIssues(
  spec: GenUiAppSpec,
  defaultEval: EvaluatedGenUiApp,
): string[] {
  const issues: string[] = [];

  for (const w of spec.widgets) {
    if (w.type !== "breakdown" || w.items.length < 2) continue;
    const hasVnd = w.items.some((it) => it.format === "vnd");
    const hasUsd = w.items.some((it) => isUsdBreakdownFormat(it.format));
    const hasOtherNonVnd = w.items.some((it) => it.format !== "vnd");

    if (hasVnd && (hasUsd || hasOtherNonVnd)) {
      issues.push(
        `Mixed-unit breakdown in '${w.title}': combines VND with USD/non-VND items (causes USD bars to collapse to 0.0%)`,
      );
    }
  }

  for (const w of defaultEval.widgets) {
    if (w.type !== "breakdown" || w.items.length < 2) continue;
    const positiveNonZero = w.items.filter((it) => Number.isFinite(it.value) && it.value > 1e-9);
    if (positiveNonZero.length < 2) continue;
    const total = positiveNonZero.reduce((acc, it) => acc + it.value, 0);
    const maxVal = Math.max(...positiveNonZero.map((it) => it.value));
    const minVal = Math.min(...positiveNonZero.map((it) => it.value));
    if (minVal > 0 && maxVal / minVal > 1_000 && (minVal / total) * 100 < 0.5) {
      issues.push(
        `Mixed-scale breakdown in '${w.title}': ${Math.round(maxVal / minVal)}x scale gap collapses a positive item below 0.5% share`,
      );
    }
  }

  return issues;
}

function buildComputedDependencyMap(spec: GenUiAppSpec): Map<string, Set<string>> {
  const direct = new Map<string, Set<string>>();
  for (const c of spec.computed ?? []) {
    const refs = new Set<string>();
    const ids = c.formula.match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) ?? [];
    for (const id of ids) {
      if (id !== c.key) refs.add(id);
    }
    direct.set(c.key, refs);
  }
  const transitive = new Map<string, Set<string>>();
  const visit = (key: string, seen: Set<string>): Set<string> => {
    const cached = transitive.get(key);
    if (cached) return cached;
    const out = new Set<string>();
    const deps = direct.get(key);
    if (deps) {
      for (const dep of deps) {
        out.add(dep);
        if (!seen.has(dep) && direct.has(dep)) {
          seen.add(dep);
          for (const sub of visit(dep, seen)) out.add(sub);
        }
      }
    }
    transitive.set(key, out);
    return out;
  };
  for (const key of direct.keys()) {
    visit(key, new Set([key]));
  }
  return transitive;
}

function formulaDependsOnKey(
  formula: string,
  targetKey: string,
  depMap: Map<string, Set<string>>,
): boolean {
  const trimmed = formula.trim();
  if (!targetKey || trimmed === targetKey) return false;
  const ids = trimmed.match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) ?? [];
  for (const id of ids) {
    if (id === targetKey) return true;
    if (depMap.get(id)?.has(targetKey)) return true;
  }
  return false;
}

function isAggregateBreakdownItem(item: { label: string; formula: string }): boolean {
  const normalizedFormula = item.formula.trim().replace(/^[+-]\s*/, "");
  return (
    AGGREGATE_BREAKDOWN_LABEL_RE.test(item.label.trim()) ||
    AGGREGATE_BREAKDOWN_FORMULA_RE.test(normalizedFormula)
  );
}

function isComplementSubtractionOfPeer(
  formula: string,
  otherKey: string,
  computedFormulaMap: Map<string, string>,
): boolean {
  const trimmed = formula.trim();
  const bareMatch = /^[+-]?\s*([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(trimmed);
  const expr = bareMatch ? (computedFormulaMap.get(bareMatch[1]) ?? trimmed) : trimmed;
  const escaped = otherKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const subtractedRe = new RegExp(`-\\s*${escaped}\\b`);
  const addedRe = new RegExp(`(?:^|[+(,]\\s*)${escaped}\\b`);
  return subtractedRe.test(expr) && !addedRe.test(expr);
}

/**
 * Exempts legitimate leverage / capital-structure legs where a debt/borrow leg
 * (e.g. `borrowUsd = initialCollateralUsd * (ltvPct / 100)`) or a sub-allocation ratio
 * is derived multiplicatively from a collateral/equity peer without summing it.
 */
function isCapitalStructureRatioOfPeer(
  item: { label: string; formula: string },
  otherItem: { label: string; formula: string },
  otherKey: string,
  computedFormulaMap: Map<string, string>,
): boolean {
  if (isAggregateBreakdownItem(item)) return false;
  const trimmed = item.formula.trim();
  const bareMatch = /^[+-]?\s*([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(trimmed);
  const itemKey = bareMatch ? bareMatch[1] : "";
  const expr = itemKey ? (computedFormulaMap.get(itemKey) ?? trimmed) : trimmed;
  if (expr.replace(/\s+/g, "") === otherKey) return false;

  const escaped = otherKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Must scale `otherKey` multiplicatively (or via safeDiv) and NOT add it as a summand (`+ otherKey` or `otherKey +`)
  const hasAdditiveSummand =
    new RegExp(`\\+\\s*${escaped}\\b|\\b${escaped}\\s*\\+`).test(expr);
  if (hasAdditiveSummand) return false;

  const scalesPeer =
    new RegExp(`\\b${escaped}\\s*\\*|\\*\\s*${escaped}\\b`).test(expr) ||
    new RegExp(`safeDiv\\s*\\([^)]*\\b${escaped}\\b`).test(expr);
  if (!scalesPeer) return false;

  const itemHint = `${itemKey} ${item.label}`;
  const peerHint = `${otherKey} ${otherItem.label}`;
  const looksLikeDebtOrBorrowLeg =
    /(?:borrow|debt|loan|ltv|vay|n[oợ]|kamino|marginfi|drift|lp(?:cap|capital|base|quote|sol|usdc)?)/i.test(
      itemHint,
    );
  const looksLikeCollateralOrBaseLeg =
    /(?:collateral|equity|stake|jito|principal|capital|borrow|debt|th[eế]\s*ch[aấ]p|v[oố]n)/i.test(
      peerHint,
    );
  const usesRatioFactor =
    /(?:ltv|leverage|ratio|share|pct|percent|weight|swap|0\.\d+)/i.test(expr);

  return looksLikeDebtOrBorrowLeg && looksLikeCollateralOrBaseLeg && usesRatioFactor;
}

function detectDoubleCountingBreakdownIssues(
  spec: GenUiAppSpec,
  defaultEval: EvaluatedGenUiApp,
  marketCtx: Record<string, number>,
): SplitIssues {
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];
  const depMap = buildComputedDependencyMap(spec);
  const computedFormulaMap = new Map(
    (spec.computed ?? []).map((c) => [c.key, c.formula]),
  );

  // Build perturbed evaluations across sliders — prioritize weight/allocation sliders first so
  // legitimate 50/30/20 capital splits (where 50% == 30% + 20% at defaults) are perturbed properly
  // and NEVER mistaken for structural sum-of-parts double-counting.
  const perturbedEvals: EvaluatedGenUiApp[] = [];
  const orderedInputs = [...spec.inputs].sort((a, b) => {
    const aWeight = a.unit === "%" && /(?:weight|share|alloc|pct|leg|paxg|spot|stake|lp|reserve)/i.test(a.key) ? 0 : 1;
    const bWeight = b.unit === "%" && /(?:weight|share|alloc|pct|leg|paxg|spot|stake|lp|reserve)/i.test(b.key) ? 0 : 1;
    return aWeight - bWeight;
  });
  for (const inp of orderedInputs) {
    if (inp.kind !== "slider" || inp.max <= inp.min || SWEEP_INPUT_RE.test(inp.key)) continue;
    const up = Math.min(
      inp.max,
      inp.defaultValue + Math.max(inp.step, (inp.max - inp.min) * 0.2),
    );
    const down = Math.max(
      inp.min,
      inp.defaultValue - Math.max(inp.step, (inp.max - inp.min) * 0.2),
    );
    const candidate =
      Math.abs(up - inp.defaultValue) > 1e-9 ? up : down;
    if (Math.abs(candidate - inp.defaultValue) > 1e-9) {
      perturbedEvals.push(
        evaluateGenUiApp(spec, { ...defaultEval.values, [inp.key]: candidate }, marketCtx),
      );
      if (perturbedEvals.length >= 6) break;
    }
  }
  const totalCapitalVal = resolveTotalPortfolioEquityUsd(defaultEval.scope, marketCtx);

  let breakdownIdx = 0;
  for (const w of spec.widgets) {
    if (w.type !== "breakdown") continue;
    const evalW = defaultEval.widgets.filter((ew) => ew.type === "breakdown")[breakdownIdx];
    const pertWs = perturbedEvals
      .map((pe) => pe.widgets.filter((ew) => ew.type === "breakdown")[breakdownIdx])
      .filter((pw): pw is Extract<EvaluatedGenUiApp["widgets"][number], { type: "breakdown" }> =>
        Boolean(pw && pw.type === "breakdown"),
      );
    breakdownIdx += 1;

    if (w.items.length < 2) continue;

    // 1. Aggregate/Net/Total item mixed into a proportion breakdown (hard structural double-count)
    for (const it of w.items) {
      if (isAggregateBreakdownItem(it)) {
        hardErrors.push(
          `Double-counting breakdown in '${w.title}': aggregate/net summary '${it.label}' cannot be combined with component parts in a proportion bar`,
        );
      }
    }

    // 2. Duplicate normalized formula or direct computed-variable dependency (parent + child in same bar)
    const seenFormulas = new Map<string, string>();
    const bareKeys = w.items.map((it) => {
      const m = /^[+-]?\s*([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(it.formula.trim());
      return m ? m[1] : null;
    });

    for (let i = 0; i < w.items.length; i += 1) {
      const it = w.items[i];
      const norm = it.formula.replace(/\s+/g, "");
      const dupOf = seenFormulas.get(norm);
      if (dupOf) {
        hardErrors.push(
          `Double-counting breakdown in '${w.title}': '${it.label}' duplicates formula of '${dupOf}'`,
        );
      } else {
        seenFormulas.set(norm, it.label);
      }

      for (let j = 0; j < w.items.length; j += 1) {
        if (i === j) continue;
        const otherKey = bareKeys[j];
        if (
          otherKey &&
          formulaDependsOnKey(it.formula, otherKey, depMap) &&
          !isComplementSubtractionOfPeer(it.formula, otherKey, computedFormulaMap) &&
          !isCapitalStructureRatioOfPeer(it, w.items[j], otherKey, computedFormulaMap)
        ) {
          hardErrors.push(
            `Double-counting breakdown in '${w.title}': '${it.label}' (${it.formula}) depends on child component '${w.items[j].label}' (${otherKey})`,
          );
          break;
        }
      }
    }

    // 3. Heuristic sum-of-parts check (soft advisory warning only — never rejects valid 50/30/20 splits)
    if (evalW && evalW.type === "breakdown" && evalW.items.length >= 3 && pertWs.length > 0) {
      const grandTotal = evalW.items.reduce((acc, item) => acc + item.value, 0);
      const isExactCapitalPartition =
        totalCapitalVal > 0 &&
        Math.abs(grandTotal - totalCapitalVal) <= Math.max(1, totalCapitalVal * 0.02);

      if (!isExactCapitalPartition) {
        for (let i = 0; i < evalW.items.length; i += 1) {
          const val = evalW.items[i].value;
          const sumOthers = evalW.items.reduce(
            (acc, item, idx) => (idx === i ? acc : acc + item.value),
            0,
          );
          const tol = Math.max(0.05, Math.abs(sumOthers) * 1e-4);
          if (Math.abs(val) <= 1e-3 || Math.abs(val - sumOthers) > tol) continue;

          const holdsAcrossAllPerturbations = pertWs.every((pw) => {
            const pVal = pw.items[i]?.value ?? 0;
            const pSumOthers = pw.items.reduce(
              (acc, item, idx) => (idx === i ? acc : acc + item.value),
              0,
            );
            const pTol = Math.max(0.05, Math.abs(pSumOthers) * 1e-4);
            return Math.abs(pVal - pSumOthers) <= pTol;
          });

          if (holdsAcrossAllPerturbations) {
            softWarnings.push(
              `Double-counting breakdown advisory in '${w.title}': '${evalW.items[i].label}' equals the sum of the remaining items across perturbed sliders`,
            );
            break;
          }
        }
      }
    }
  }

  return { hardErrors, softWarnings };
}

function sanitizeMixedBreakdownWidgets(spec: GenUiAppSpec): {
  spec: GenUiAppSpec;
  sanitized: boolean;
  repairs: string[];
} {
  let sanitized = false;
  const repairs: string[] = [];
  const depMap = buildComputedDependencyMap(spec);
  const computedFormulaMap = new Map(
    (spec.computed ?? []).map((c) => [c.key, c.formula]),
  );
  const nonBreakdownCount = spec.widgets.filter((w) => w.type !== "breakdown").length;
  const nextWidgets: GenUiWidgetSpec[] = [];

  for (const w of spec.widgets) {
    if (w.type !== "breakdown" || w.items.length < 2) {
      nextWidgets.push(w);
      continue;
    }

    let items = w.items;

    // Step A: Currency purity (never mix VND with USD/other)
    const vndItems = items.filter((it) => it.format === "vnd");
    const usdItems = items.filter((it) => isUsdBreakdownFormat(it.format));
    const otherItems = items.filter(
      (it) => it.format !== "vnd" && !isUsdBreakdownFormat(it.format),
    );
    if (vndItems.length > 0 && (usdItems.length > 0 || otherItems.length > 0)) {
      sanitized = true;
      repairs.push(`Normalized mixed-currency breakdown '${w.title}' to primary unit`);
      if (usdItems.length > 0 && usdItems.length >= vndItems.length) {
        items = usdItems;
      } else if (vndItems.length > usdItems.length && vndItems.length >= otherItems.length) {
        items = vndItems;
      } else if (usdItems.length > 0) {
        items = usdItems;
      } else {
        items = otherItems;
      }
    }

    // Step B: Strip aggregate/net/total items & parent-depends-on-child double-counting items
    const bareKeys = items.map((it) => {
      const m = /^[+-]?\s*([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(it.formula.trim());
      return m ? m[1] : null;
    });
    const seenFormulas = new Set<string>();
    const independentItems = items.filter((it, idx) => {
      const norm = it.formula.replace(/\s+/g, "");
      if (seenFormulas.has(norm)) return false;
      if (isAggregateBreakdownItem(it)) return false;
      const dependsOnPeer = bareKeys.some(
        (otherKey, j) =>
          j !== idx &&
          otherKey !== null &&
          formulaDependsOnKey(it.formula, otherKey, depMap) &&
          !isComplementSubtractionOfPeer(it.formula, otherKey, computedFormulaMap) &&
          !isCapitalStructureRatioOfPeer(it, items[j], otherKey, computedFormulaMap),
      );
      if (dependsOnPeer) return false;
      seenFormulas.add(norm);
      return true;
    });

    if (independentItems.length !== items.length) {
      sanitized = true;
      if (independentItems.length >= 2) {
        repairs.push(`Removed double-counted aggregate item(s) from breakdown '${w.title}'`);
        nextWidgets.push({ ...w, items: independentItems });
      } else if (nonBreakdownCount === 0 && independentItems.length >= 1) {
        repairs.push(`Pruned double-counted item(s) in breakdown '${w.title}'`);
        nextWidgets.push({ ...w, items: independentItems });
      } else {
        repairs.push(`Dropped degenerate double-counted breakdown widget '${w.title}'`);
      }
      continue;
    }

    nextWidgets.push(items === w.items ? w : { ...w, items });
  }

  return sanitized
    ? { spec: { ...spec, widgets: nextWidgets }, sanitized: true, repairs }
    : { spec, sanitized: false, repairs: [] };
}

function detectSlippageConsistencyIssues(
  spec: GenUiAppSpec,
  defaultEval: EvaluatedGenUiApp,
  expectedSlippagePct?: number | null,
): SplitIssues {
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];
  if (
    expectedSlippagePct === undefined ||
    expectedSlippagePct === null ||
    !Number.isFinite(expectedSlippagePct) ||
    expectedSlippagePct < 0
  ) {
    return { hardErrors, softWarnings };
  }

  const slipKey = (spec.computed ?? [])
    .map((c) => c.key)
    .find((k) => SLIPPAGE_VAR_RE.test(k));
  if (!slipKey) return { hardErrors, softWarnings };

  const entryKey = spec.inputs
    .map((i) => i.key)
    .find((k) => CAPITAL_SLIDER_RE.test(k));
  const entryUsd = entryKey ? defaultEval.scope[entryKey] : NaN;
  const actualSlipUsd = defaultEval.computed[slipKey];
  if (!Number.isFinite(entryUsd) || entryUsd <= 0 || !Number.isFinite(actualSlipUsd)) {
    return { hardErrors, softWarnings };
  }

  // On multi-protocol / multi-branch / leveraged pipelines, slippage applies only to swapped leg(s),
  // never 100% of total portfolio capital — treat divergence there as a soft advisory only.
  const isMultiLegPipeline =
    (spec.executionSteps?.length ?? 0) >= 2 ||
    spec.inputs.some((i) => /(?:ltv|borrow|leverage|leg\d|paxg|stakeShare)/i.test(i.key));

  const expectedSlipUsd = Math.min(entryUsd, entryUsd * (expectedSlippagePct / 100));
  const tol = Math.max(0.5, expectedSlipUsd * 0.025);
  if (Math.abs(actualSlipUsd - expectedSlipUsd) > tol) {
    const msg = `Slippage consistency check failed: computed.${slipKey} ($${actualSlipUsd.toFixed(2)}) diverges from live Jupiter impact ${expectedSlippagePct.toFixed(2)}% (expected ~$${expectedSlipUsd.toFixed(2)})`;
    if (isMultiLegPipeline) {
      softWarnings.push(msg);
    } else {
      hardErrors.push(msg);
    }
  }
  return { hardErrors, softWarnings };
}

function detectSliderMonotonicityAndHeadroomIssues(
  spec: GenUiAppSpec,
  marketCtx: Record<string, number>,
): SplitIssues {
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];
  const defaults: Record<string, number> = {};
  for (const inp of spec.inputs) {
    defaults[inp.key] = inp.defaultValue;
  }

  // Zero out shock slider for in-range CLMM fee/APR monotonicity probes
  const inRangeBase: Record<string, number> = { ...defaults };
  for (const inp of spec.inputs) {
    if (SWEEP_INPUT_RE.test(inp.key) && inp.min <= 0 && inp.max >= 0) {
      inRangeBase[inp.key] = 0;
    }
  }

  const computedKeys = (spec.computed ?? []).map((c) => c.key);
  const effAprKeys = computedKeys.filter((k) => EFF_APR_VAR_RE.test(k));
  const lpFeeKeys = computedKeys.filter((k) => LP_FEE_VAR_RE.test(k));

  // 1. Live-derived base/pool APR slider headroom check (max >= 1.45 * defaultValue; auto-fixed by normalizer)
  for (const inp of spec.inputs) {
    if (
      inp.kind === "slider" &&
      inp.defaultValue > 0 &&
      BASE_APR_SLIDER_RE.test(inp.key) &&
      inp.max < inp.defaultValue * 1.45
    ) {
      hardErrors.push(
        `Slider headroom check failed: '${inp.key}' starts pinned at ${inp.defaultValue}/${inp.max} (max must be >= 1.5x defaultValue)`,
      );
    }
  }

  // 2. Range/Band slider monotonicity (anti-flat-clamp check: widening range reduces effAprPct)
  const hasExplicitSwapSplit = spec.inputs.some((i) => /swap[_-]?(?:pct|share|ratio)/i.test(i.key));
  for (const inp of spec.inputs) {
    if (inp.kind !== "slider" || inp.max <= inp.min) continue;
    if (!RANGE_SLIDER_RE.test(inp.key)) continue;

    const canonical = [10, 15, 30, 50].filter((v) => v >= inp.min && v <= inp.max);
    const probes =
      canonical.length >= 3
        ? canonical
        : Array.from(
            new Set([
              inp.min,
              Number((inp.min + (inp.max - inp.min) * 0.25).toFixed(4)),
              Number((inp.min + (inp.max - inp.min) * 0.55).toFixed(4)),
              inp.max,
            ]),
          ).sort((a, b) => a - b);

    if (probes.length < 2) continue;

    const evals = probes.map((p) =>
      evaluateGenUiApp(spec, { ...inRangeBase, [inp.key]: p }, marketCtx),
    );

    for (const aprKey of effAprKeys) {
      const vals = evals.map((ev) => ev.computed[aprKey] ?? 0);
      if (vals[0] <= 1e-6) continue;
      let flatOrWrongDir = false;
      for (let i = 0; i < vals.length - 1; i += 1) {
        if (vals[i] <= vals[i + 1] + 1e-4) {
          flatOrWrongDir = true;
          break;
        }
      }
      if (flatOrWrongDir) {
        hardErrors.push(
          `Monotonicity check failed for '${inp.key}': computed.${aprKey} does not strictly decrease across [${probes.join("→")}] (got [${vals.map((v) => v.toFixed(2)).join(", ")}]) — remove flat clamp/min ceiling`,
        );
      }
    }

    for (const feeKey of lpFeeKeys) {
      const vals = evals.map((ev) => ev.computed[feeKey] ?? 0);
      if (vals[0] <= 1e-6) continue;
      let flatOrWrongDir = false;
      for (let i = 0; i < vals.length - 1; i += 1) {
        if (vals[i] <= vals[i + 1] + 1e-4) {
          flatOrWrongDir = true;
          break;
        }
      }
      if (flatOrWrongDir) {
        const msg = `Monotonicity check failed for '${inp.key}': computed.${feeKey} does not strictly decrease across [${probes.join("→")}] (got [${vals.map((v) => v.toFixed(2)).join(", ")}])`;
        // When an explicit fixed swapPct slider exists, changing range alters V3 wBase pairing efficiency
        // so LP fee USD may be non-monotonic even when effAprPct is strictly monotonic — keep advisory only.
        if (hasExplicitSwapSplit) {
          softWarnings.push(msg);
        } else {
          hardErrors.push(msg);
        }
      }
    }
  }

  // 3. Secondary Capital / Horizon / Base APR regex monotonicity probes -> softWarnings only
  // (never reject multi-branch / conditional strategies due to regex variable-name heuristics)
  if (lpFeeKeys.length > 0 || effAprKeys.length > 0) {
    for (const inp of spec.inputs) {
      if (inp.kind !== "slider" || inp.max <= inp.min) continue;
      const isCapOrDays = CAPITAL_SLIDER_RE.test(inp.key) || HORIZON_SLIDER_RE.test(inp.key);
      const isBaseApr = BASE_APR_SLIDER_RE.test(inp.key);
      if (!isCapOrDays && !isBaseApr) continue;

      const probes = Array.from(
        new Set([inp.min, inp.defaultValue, inp.max].filter((v) => v > 0)),
      ).sort((a, b) => a - b);
      if (probes.length < 2) continue;

      const targetKeys = isBaseApr
        ? [...effAprKeys, ...lpFeeKeys]
        : lpFeeKeys;
      const evals = probes.map((p) =>
        evaluateGenUiApp(spec, { ...inRangeBase, [inp.key]: p }, marketCtx),
      );

      for (const tk of targetKeys) {
        const vals = evals.map((ev) => ev.computed[tk] ?? 0);
        if (vals[vals.length - 1] <= 1e-6) continue;
        let stuckOrInverted = false;
        for (let i = 0; i < vals.length - 1; i += 1) {
          if (vals[i + 1] <= vals[i] + 1e-4) {
            stuckOrInverted = true;
            break;
          }
        }
        if (stuckOrInverted) {
          softWarnings.push(
            `Monotonicity advisory for '${inp.key}': computed.${tk} did not strictly increase across [${probes.join("→")}] (got [${vals.map((v) => v.toFixed(2)).join(", ")}])`,
          );
        }
      }
    }
  }

  return { hardErrors, softWarnings };
}

function evalComputedAtSweep(
  spec: GenUiAppSpec,
  marketCtx: Record<string, number>,
  sweepVar: string,
  sweepVal: number,
): Record<string, number> {
  const scope: Record<string, number> = { ...marketCtx };
  for (const inp of spec.inputs) {
    scope[inp.key] = inp.defaultValue;
  }
  scope[sweepVar] = sweepVal;

  const computed: Record<string, number> = {};
  for (const c of spec.computed ?? []) {
    if (c.key === sweepVar) {
      computed[c.key] = sweepVal;
      continue;
    }
    const res = evaluateSafeFormula(c.formula, scope);
    const val = res.ok && Number.isFinite(res.value) ? res.value : 0;
    scope[c.key] = val;
    computed[c.key] = val;
  }
  return computed;
}

function resolvePriceShockSweepVar(
  spec: GenUiAppSpec,
): { key: string; mode: "price" | "ratio" | "pct" } | null {
  let candidateKey: string | null = null;
  let formatHint: GenUiValueFormat | undefined;

  for (const inp of spec.inputs) {
    if (SWEEP_INPUT_RE.test(inp.key)) {
      candidateKey = inp.key;
      if (inp.unit === "$") formatHint = "price";
      else if (inp.unit === "%") formatHint = "pct";
      break;
    }
  }

  if (!candidateKey) {
    for (const w of spec.widgets) {
      if (w.type === "scenario-table" && /price|shock|change|ratio|move|delta/i.test(w.rowVar)) {
        candidateKey = w.rowVar;
        formatHint = w.rowLabelFormat;
        break;
      }
      if (w.type === "chart" && /price|shock|change|ratio|move|delta/i.test(w.xVar)) {
        candidateKey = w.xVar;
        formatHint = w.xFormat;
        break;
      }
    }
  }

  if (!candidateKey) {
    for (const w of spec.widgets) {
      if (w.type === "scenario-table") {
        candidateKey = w.rowVar;
        formatHint = w.rowLabelFormat;
        break;
      }
      if (w.type === "chart") {
        candidateKey = w.xVar;
        formatHint = w.xFormat;
        break;
      }
    }
  }

  if (!candidateKey) return null;

  if (/ratio/i.test(candidateKey)) {
    return { key: candidateKey, mode: "ratio" };
  }
  if (
    formatHint === "price" ||
    (/price/i.test(candidateKey) && !/pct|percent|shock|change/i.test(candidateKey))
  ) {
    return { key: candidateKey, mode: "price" };
  }
  return { key: candidateKey, mode: "pct" };
}

function detectImpermanentLossInvariantIssues(
  spec: GenUiAppSpec,
  marketCtx: Record<string, number>,
  defaultEval: EvaluatedGenUiApp,
): string[] {
  const issues: string[] = [];
  const ilKeys = (spec.computed ?? [])
    .map((c) => c.key)
    .filter((k) => IL_VAR_RE.test(k));

  const sweep = resolvePriceShockSweepVar(spec);
  if (ilKeys.length > 0 && sweep) {
    const spot = marketCtx.spotPrice > 0 ? marketCtx.spotPrice : 100;
    const testShocks = [-30, -15, 0, 15, 30] as const;
    const snapshots = testShocks.map((shockPct) => {
      const sweepVal =
        sweep.mode === "price"
          ? spot * (1 + shockPct / 100)
          : sweep.mode === "ratio"
            ? 1 + shockPct / 100
            : shockPct;
      return {
        shockPct,
        computed: evalComputedAtSweep(spec, marketCtx, sweep.key, sweepVal),
      };
    });

    for (const ilKey of ilKeys) {
      let positiveViolation: { shockPct: number; val: number } | null = null;
      const byShock = new Map<number, number>();

      for (const snap of snapshots) {
        const v = snap.computed[ilKey];
        if (!Number.isFinite(v)) continue;
        byShock.set(snap.shockPct, v);
        if (v > 0.05 && positiveViolation === null) {
          positiveViolation = { shockPct: snap.shockPct, val: v };
        }
      }

      if (positiveViolation) {
        issues.push(
          `Impermanent Loss invariant violated in computed.${ilKey} at ${positiveViolation.shockPct}% shock: IL must be <= 0 vs initial-inventory HODL, got +${positiveViolation.val.toFixed(2)}`,
        );
        continue;
      }

      const vZero = byShock.get(0);
      if (vZero !== undefined && Math.abs(vZero) > 1e-4) {
        issues.push(
          `Impermanent Loss invariant violated in computed.${ilKey} at 0% shock: IL(0%) must equal 0, got ${vZero.toFixed(4)}`,
        );
        continue;
      }

      // Skip strict non-zero IL < 0 check if the LP allocation is currently $0 at default inputs
      const lpCapKeys = [
        "lpPrincipalUsd",
        "lpCapitalUsd",
        "lpCapUsd",
        "lpBudgetUsd",
        "lpHodlUsd",
        "lpPosUsd",
      ];
      const lpCapFound = lpCapKeys.some((k) => typeof defaultEval.scope[k] === "number");
      const hasPositiveLpCapital =
        !lpCapFound ||
        lpCapKeys.some(
          (k) => typeof defaultEval.scope[k] === "number" && defaultEval.scope[k] > 1,
        );
      if (!hasPositiveLpCapital) continue;

      const nonZeroViolations = [-30, -15, 15, 30]
        .map((s) => ({ shockPct: s, val: byShock.get(s) }))
        .filter((item): item is { shockPct: number; val: number } =>
          item.val !== undefined && item.val >= -1e-4,
        );

      if (nonZeroViolations.length > 0) {
        const sample = nonZeroViolations[0];
        issues.push(
          `Impermanent Loss invariant violated in computed.${ilKey}: IL must be strictly < 0 at non-zero price shock (${sample.shockPct}% gave ${sample.val.toFixed(4)})`,
        );
      }
    }
  }

  // Also check evaluated scenario-table IL columns directly in case an LLM wrote inline IL formulas
  for (const w of defaultEval.widgets) {
    if (w.type !== "scenario-table") continue;
    for (let colIdx = 0; colIdx < w.columns.length; colIdx += 1) {
      const col = w.columns[colIdx];
      if (!IL_LABEL_RE.test(col.label)) continue;
      for (const row of w.rows) {
        const cell = row.cells[colIdx];
        if (cell && Number.isFinite(cell.value) && cell.value > 0.05) {
          issues.push(
            `Impermanent Loss invariant violated in table '${w.title}.${col.label}' at ${row.rowLabelFormatted}: IL must be <= 0, got +${cell.value.toFixed(2)}`,
          );
          break;
        }
      }
    }
  }

  return issues;
}

function detectExecutionStepsInvariantIssues(
  spec: GenUiAppSpec,
  defaultEval: EvaluatedGenUiApp,
  marketCtx: Record<string, number>,
): SplitIssues {
  const steps = spec.executionSteps;
  if (!steps || steps.length === 0) return { hardErrors: [], softWarnings: [] };
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];

  // 1. Finite amountFormula across default + single-slider boundary vectors,
  // and strictly non-negative at defaults (synthetic all-max of independent % sliders can exceed 100%
  // on complement remainders, which evaluateGenUiApp/resolveLiveStepMetrics cleanly clamp to 0 & hide).
  const checkVectors = buildBoundaryInputVectors(spec).slice(0, 12);
  const seenNonFiniteSteps = new Set<string>();
  for (const vec of checkVectors) {
    const ev =
      vec.name === "defaults"
        ? defaultEval
        : evaluateGenUiApp(spec, vec.values, marketCtx);
    for (const step of steps) {
      const res = evaluateSafeFormula(step.amountFormula, ev.scope);
      if (!res.ok || !Number.isFinite(res.value)) {
        if (!seenNonFiniteSteps.has(step.id)) {
          seenNonFiniteSteps.add(step.id);
          hardErrors.push(
            `Execution step '${step.id}' amountFormula is non-finite at ${vec.name}`,
          );
        }
      } else if (vec.name === "defaults" && res.value < -0.01) {
        hardErrors.push(
          `Execution step '${step.id}' amountFormula evaluates negative (${res.value.toFixed(2)}) at defaults — wrap remainder expressions with max(0, ...)`,
        );
      }
    }
  }

  // 2. Self-transfer, Kamino supply-vs-borrow, token-qty-as-USD unit advisory & LP range advisory checks at defaults
  const evalById = new Map(defaultEval.executionSteps.map((s) => [s.id, s]));
  const specById = new Map(
    steps.map((s) => [s.id, s as (typeof steps)[number] & ExtendedExecutionStepFields]),
  );
  const spotPrice = marketCtx.spotPrice > 0 ? marketCtx.spotPrice : 100;
  for (const step of steps) {
    const evStep = evalById.get(step.id);
    if (!evStep) continue;
    const inSymUpper = step.inputSymbol.trim().toUpperCase();
    const outSymUpper = step.outputSymbol.trim().toUpperCase();
    if (
      (step.action === "swap" || step.action === "stake" || step.action === "borrow") &&
      inSymUpper === outSymUpper
    ) {
      const hint =
        step.action === "swap"
          ? `use protocol:"reserve", action:"hold" for keeping ${step.inputSymbol} cash`
          : step.action === "borrow"
            ? `borrow must map collateral → debt token (e.g. jitoSOL → USDC), never identical token`
            : `stake must map base → LST token (e.g. SOL → jitoSOL), never identical token`;
      hardErrors.push(
        `Execution step '${step.id}' (${step.action}) uses identical token '${step.inputSymbol} → ${step.outputSymbol}' — ${hint}`,
      );
    }
    if (
      step.protocol === "kamino" &&
      step.action === "borrow" &&
      STABLE_STEP_SYMBOLS.has(inSymUpper)
    ) {
      hardErrors.push(
        `Execution step '${step.id}' uses protocol:"kamino", action:"borrow" with stablecoin input '${step.inputSymbol}' — use action:"supply" for Kamino lending/earn deposits (reserve action:"borrow" for volatile collateral → debt)`,
      );
    }
    // Regex-based unit-name heuristics -> softWarnings (avoids false positives on non-SOL tokens priced ~$1)
    const isNonStableSingleInput =
      !STABLE_STEP_SYMBOLS.has(inSymUpper) &&
      !step.inputSymbol.includes("+") &&
      !step.inputSymbol.includes("/");
    if (evStep.active && isNonStableSingleInput && step.action !== "lp") {
      const formulaLooksLikeTokenQty =
        STEP_TOKEN_QTY_VAR_RE.test(step.amountFormula) &&
        !STEP_USD_NOTIONAL_RE.test(step.amountFormula) &&
        !STEP_PRICE_MULT_RE.test(step.amountFormula);
      const valueEqualsTokenQty =
        evStep.tokenAmountUi !== undefined &&
        evStep.tokenAmountUi > 0 &&
        evStep.amountUsd > 0 &&
        Math.abs(spotPrice - 1) > 0.15 &&
        Math.abs(evStep.amountUsd - evStep.tokenAmountUi) /
          Math.max(evStep.tokenAmountUi, 1) <=
          0.05;
      if (formulaLooksLikeTokenQty) {
        softWarnings.push(
          `Execution step '${step.id}' unit advisory: amountFormula ('${step.amountFormula}') may evaluate native ${step.inputSymbol} token quantity — prefer USD notional in amountFormula and token qty in tokenAmountFormula`,
        );
      } else if (valueEqualsTokenQty) {
        softWarnings.push(
          `Execution step '${step.id}' unit advisory: amountUsd ($${evStep.amountUsd.toFixed(2)}) equals tokenAmountUi (${evStep.tokenAmountUi} ${step.inputSymbol}) — verify amountFormula multiplies token quantity by price`,
        );
      }
    }
    if (step.action === "lp" && evStep.active) {
      if (
        evStep.rangeLowPct !== undefined &&
        (evStep.rangeLowPct <= 0 || evStep.rangeLowPct >= 99)
      ) {
        if (evStep.rangeLowPct < 0) {
          hardErrors.push(
            `Execution step '${step.id}' rangeLowFormula must be positive (got ${evStep.rangeLowPct}%)`,
          );
        } else {
          softWarnings.push(
            `Execution step '${step.id}' rangeLowFormula should be a % bound in (0, 99)% rather than a raw price (got ${evStep.rangeLowPct})`,
          );
        }
      }
      if (
        evStep.rangeHighPct !== undefined &&
        (evStep.rangeHighPct <= 0 || evStep.rangeHighPct > 500)
      ) {
        if (evStep.rangeHighPct < 0) {
          hardErrors.push(
            `Execution step '${step.id}' rangeHighFormula must be positive (got ${evStep.rangeHighPct}%)`,
          );
        } else {
          softWarnings.push(
            `Execution step '${step.id}' rangeHighFormula should be a % bound in (0, 500]% (got ${evStep.rangeHighPct})`,
          );
        }
      }
    }
  }

  // 3. 2-Asset CLMM LP Base-Prep Rule: NEVER swap 100% of LP capital into token A (hard error);
  // minor drift vs exact V3 weight (e.g. explicit user 50/50 split) is a soft advisory warning.
  const lpSteps = defaultEval.executionSteps.filter(
    (s) => s.action === "lp" && s.active && s.amountUsd >= 10,
  );
  for (const step of defaultEval.executionSteps) {
    if (step.action !== "swap" || !step.active) continue;
    const rawStep = specById.get(step.id);
    let pairedLp = step.feedsLpStepId ? evalById.get(step.feedsLpStepId) : undefined;
    if (!pairedLp && /lp|prep|orca|raydium|meteora|whirlpool/i.test(`${step.id} ${step.title}`)) {
      const swapOutUpper = step.outputSymbol.trim().toUpperCase();
      pairedLp = lpSteps.find((lp) => {
        const lpOut = lp.outputSymbol.trim().toUpperCase();
        const lpIn = lp.inputSymbol.trim().toUpperCase();
        return (
          lpOut === swapOutUpper ||
          lpIn === swapOutUpper ||
          lpOut.startsWith(`${swapOutUpper}/`)
        );
      });
    }
    if (pairedLp && pairedLp.action === "lp" && pairedLp.amountUsd >= 10) {
      const ratio = step.amountUsd / pairedLp.amountUsd;
      const hasBounds =
        pairedLp.rangeLowPct !== undefined &&
        pairedLp.rangeHighPct !== undefined &&
        pairedLp.rangeLowPct > 0 &&
        pairedLp.rangeLowPct < 99 &&
        pairedLp.rangeHighPct > 0 &&
        pairedLp.rangeHighPct <= 500;
      const expectedW = hasBounds
        ? computeClmmBaseWeight(pairedLp.rangeLowPct!, pairedLp.rangeHighPct!)
        : null;
      const maxAllowedRatio =
        expectedW !== null
          ? Math.min(0.99, Math.max(0.92, expectedW + 0.04))
          : 0.92;
      if (ratio >= 0.99 || ratio >= maxAllowedRatio) {
        hardErrors.push(
          `2-asset CLMM LP violation on '${step.id}': swaps $${step.amountUsd.toFixed(0)} (${(ratio * 100).toFixed(0)}% of $${pairedLp.amountUsd.toFixed(0)} LP capital) into ${step.outputSymbol}. Only swap the exact V3 base-token fraction${expectedW !== null ? ` (~${(expectedW * 100).toFixed(1)}%)` : " (~35–60%)"}, leaving the USDC leg untouched.`,
        );
      } else if (hasBounds && expectedW !== null) {
        const upstreamStep = rawStep?.dependsOnStepId
          ? specById.get(rawStep.dependsOnStepId)
          : undefined;
        const isBorrowFundedSplit =
          rawStep?.fundingSource === "lp-prep" ||
          rawStep?.fundingSource === "borrowed" ||
          upstreamStep?.action === "borrow" ||
          spec.inputs.some((i) => /swap[_-]?(?:pct|share|ratio)|borrow[_-]?swap/i.test(i.key));
        const isExplicitHalfSplit =
          isBorrowFundedSplit &&
          Math.abs(ratio - 0.5) <= 0.06 &&
          expectedW >= 0.25 &&
          expectedW <= 0.75;
        if (!isExplicitHalfSplit && Math.abs(ratio - expectedW) > 0.14) {
          softWarnings.push(
            `CLMM LP prep-swap advisory on '${step.id}': swaps ${(ratio * 100).toFixed(1)}% of LP capital vs exact V3 weight ${(expectedW * 100).toFixed(1)}% for [-${pairedLp.rangeLowPct}%, +${pairedLp.rangeHighPct}%]`,
          );
        }
      }
    }
  }

  // 4. Bucketed Capital Conservation (supports unleveraged splits, chained borrows, AND multi-branch portfolios)
  // Kamino supply/withdraw/repay is unleveraged lending, NOT borrow leverage.
  const hasLeverage =
    spec.inputs.some((i) => /leverage|borrow|ltv/i.test(i.key)) ||
    steps.some((s) => s.action === "borrow");

  const totalEquityUsd = resolveTotalPortfolioEquityUsd(defaultEval.scope, marketCtx);

  const borrowStepSum = defaultEval.executionSteps.reduce(
    (acc, s) => (s.active && s.action === "borrow" ? acc + s.amountUsd : acc),
    0,
  );
  const debtScopeKey = ["borrowUsd", "debtUsd", "borrowedUsd", "loanUsd"].find(
    (k) => typeof defaultEval.scope[k] === "number" && defaultEval.scope[k] > 0,
  );
  const totalBorrowedUsd =
    borrowStepSum > 0 ? borrowStepSum : debtScopeKey ? defaultEval.scope[debtScopeKey] : 0;

  // Build unified upstream parent adjacency from dependsOnStepId, dependsOnStepIds, AND executionEdges
  // (excluding wallet_root, loop-back, and conditional edges) so DAG-wired LLM specs are bucketed accurately.
  const parentsByStepId = new Map<string, string[]>();
  const addStepParent = (childId: string, parentId: string | undefined) => {
    const clean = (parentId ?? "").trim();
    if (!clean || clean === childId || clean === "wallet_root" || !specById.has(clean)) return;
    const list = parentsByStepId.get(childId) ?? [];
    if (!list.includes(clean)) list.push(clean);
    parentsByStepId.set(childId, list);
  };
  for (const s of steps) {
    const ext = s as typeof s & ExtendedExecutionStepFields;
    addStepParent(s.id, ext.dependsOnStepId);
    for (const pid of ext.dependsOnStepIds ?? []) {
      addStepParent(s.id, pid);
    }
  }
  for (const edge of spec.executionEdges ?? []) {
    if (edge.kind === "loop-back" || edge.kind === "conditional") continue;
    addStepParent(edge.to, edge.from);
  }

  // Identify swap steps that feed an LP step (via explicit feedsLpStepId, dependsOnStepId(s), or executionEdges)
  const swapFeedsLpIds = new Set<string>();
  for (const s of steps) {
    if (s.action === "swap" && s.feedsLpStepId) {
      swapFeedsLpIds.add(s.id);
    }
    if (s.action === "lp") {
      for (const pid of parentsByStepId.get(s.id) ?? []) {
        const parentSpec = specById.get(pid);
        if (parentSpec?.action === "swap") {
          swapFeedsLpIds.add(pid);
        }
      }
    }
  }

  const hasChainedStepMeta =
    steps.some((s) => {
      const ext = s as typeof s & ExtendedExecutionStepFields;
      return Boolean(
        ext.fundingSource ||
          ext.dependsOnStepId ||
          (ext.dependsOnStepIds && ext.dependsOnStepIds.length > 0),
      );
    }) ||
    Boolean(
      spec.executionEdges?.some(
        (e) => e.from !== "wallet_root" && e.kind !== "loop-back" && e.kind !== "conditional",
      ),
    );

  const resolveBucket = (
    evStep: EvaluatedGenUiApp["executionSteps"][number],
  ): ExtendedStepFundingSource => {
    const ext = specById.get(evStep.id);
    if (ext?.fundingSource) return ext.fundingSource;
    if (evStep.feedsLpStepId || swapFeedsLpIds.has(evStep.id)) return "lp-prep";
    if (evStep.fundedByPriorSell) return "prior-step";
    if (evStep.action === "borrow" || evStep.action === "repay") return "prior-step";
    const directParents = parentsByStepId.get(evStep.id) ?? [];
    if (directParents.length > 0) {
      const queue = [...directParents];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        const parent = specById.get(cur);
        if (!parent) continue;
        if (parent.action === "borrow") return "borrowed";
        for (const gp of parentsByStepId.get(cur) ?? []) {
          if (!visited.has(gp)) queue.push(gp);
        }
      }
      return "prior-step";
    }
    if (evStep.action === "swap" && evStep.outputSymbol.trim().toUpperCase() === "USDC") {
      return "prior-step";
    }
    return "wallet";
  };

  if (totalEquityUsd > 0) {
    let walletSum = 0;
    let borrowedSum = 0;
    const hasLoopedLeverageInput = spec.inputs.some((i) =>
      /\bleverage\b/i.test(i.key),
    );
    const totalPositionKey = ["totalPositionUsd", "positionUsd", "grossPositionUsd"].find(
      (k) => typeof defaultEval.scope[k] === "number" && defaultEval.scope[k] > 0,
    );
    const totalPositionUsd = totalPositionKey ? defaultEval.scope[totalPositionKey] : 0;

    for (const evStep of defaultEval.executionSteps) {
      if (!evStep.active) continue;
      const bucket = resolveBucket(evStep);

      if (bucket === "wallet") {
        walletSum += evStep.amountUsd;
      } else if (bucket === "borrowed") {
        if (!evStep.feedsLpStepId && !swapFeedsLpIds.has(evStep.id)) {
          borrowedSum += evStep.amountUsd;
        }
      } else if (bucket === "prior-step" && (parentsByStepId.get(evStep.id)?.length ?? 0) > 0) {
        const isConditionalExit =
          evStep.action === "repay" ||
          Boolean(
            spec.executionEdges?.some(
              (e) => e.to === evStep.id && e.kind === "conditional",
            ),
          );
        const rawParentIds = parentsByStepId.get(evStep.id) ?? [];
        // If an LP step lists only its LP-prep swap as parent (omitting the borrow/funding parent),
        // expand through the LP-prep swap to include its upstream funding source in the cap.
        const effectiveParentIdSet = new Set<string>();
        for (const pid of rawParentIds) {
          if (evStep.action === "lp" && swapFeedsLpIds.has(pid)) {
            const swapParents = parentsByStepId.get(pid) ?? [];
            if (swapParents.length > 0) {
              for (const sp of swapParents) effectiveParentIdSet.add(sp);
              continue;
            }
          }
          effectiveParentIdSet.add(pid);
        }
        const activeParents = Array.from(effectiveParentIdSet)
          .map((pid) => evalById.get(pid))
          .filter((p): p is NonNullable<typeof p> => Boolean(p && p.active));
        const combinedParentUsd = activeParents.reduce((acc, p) => acc + p.amountUsd, 0);
        // For looped-leverage borrow models (e.g. 3x leveraged LP where debt = 2x equity against 3x total LP collateral),
        // the borrow cap is totalPositionUsd rather than unlooped initial equity.
        const upstreamCapUsd =
          evStep.action === "borrow" && hasLoopedLeverageInput && totalPositionUsd > 0
            ? Math.max(combinedParentUsd, totalPositionUsd)
            : combinedParentUsd;
        if (
          !isConditionalExit &&
          activeParents.length > 0 &&
          upstreamCapUsd > 0 &&
          evStep.amountUsd > upstreamCapUsd * 1.02 + 1
        ) {
          hardErrors.push(
            `Execution step '${evStep.id}' (${evStep.action}) consumes $${evStep.amountUsd.toFixed(0)}, exceeding upstream step(s) [${activeParents.map((p) => p.id).join("+")}] cap $${upstreamCapUsd.toFixed(0)}.`,
          );
        }
      }
    }

    if (!hasLeverage) {
      if (walletSum > totalEquityUsd * 1.02 + 1) {
        hardErrors.push(
          `Execution steps violate capital conservation: principal legs sum to $${walletSum.toFixed(0)} (> total capital $${totalEquityUsd.toFixed(0)} without leverage). Ensure branch weights sum to <= 100% and mark LP prep swaps with feedsLpStepId.`,
        );
      }
    } else if (hasChainedStepMeta) {
      if (walletSum > totalEquityUsd * 1.02 + 1) {
        hardErrors.push(
          `Execution steps violate wallet capital conservation: wallet-funded legs sum to $${walletSum.toFixed(0)} (> initial equity $${totalEquityUsd.toFixed(0)}). Mark borrow-funded legs with fundingSource:"borrowed" or dependsOnStepId.`,
        );
      }
      if (totalBorrowedUsd > 0 && borrowedSum > totalBorrowedUsd * 1.02 + 1) {
        hardErrors.push(
          `Execution steps violate borrowed-capital conservation: borrow-funded legs sum to $${borrowedSum.toFixed(0)} (> borrowed debt $${totalBorrowedUsd.toFixed(0)}). Mark LP prep swaps with feedsLpStepId / fundingSource:"lp-prep".`,
        );
      }
    } else {
      const maxCombinedBudget = totalEquityUsd + totalBorrowedUsd;
      if (maxCombinedBudget > 0 && walletSum > maxCombinedBudget * 1.02 + 1) {
        hardErrors.push(
          `Execution steps violate leveraged capital conservation: active legs sum to $${walletSum.toFixed(0)} (> equity + debt $${maxCombinedBudget.toFixed(0)}).`,
        );
      }
    }
  }

  return { hardErrors, softWarnings };
}

function detectBorrowedEquityDoubleCountIssues(
  spec: GenUiAppSpec,
  marketCtx: Record<string, number>,
): string[] {
  const issues: string[] = [];
  const hasBorrowOrLeverage =
    spec.inputs.some((i) => /leverage|borrow|ltv/i.test(i.key)) ||
    (spec.executionSteps?.some((s) => s.action === "borrow") ?? false);
  if (!hasBorrowOrLeverage) return issues;

  // Evaluate at 0% price shock so spot price PnL = 0 and IL = 0; any net profit at 0% shock
  // must come strictly from staking yield + LP fees minus borrow cost (NEVER from adding borrowUsd!).
  const zeroShockValues: Record<string, number> = {};
  for (const inp of spec.inputs) {
    if (SWEEP_INPUT_RE.test(inp.key) && inp.min <= 0 && inp.max >= 0) {
      zeroShockValues[inp.key] = 0;
    } else {
      zeroShockValues[inp.key] = inp.defaultValue;
    }
  }
  const zeroEval = evaluateGenUiApp(spec, zeroShockValues, marketCtx);

  const horizonInp = spec.inputs.find(
    (i) =>
      HORIZON_SLIDER_RE.test(i.key) ||
      /^(?:days|term[_-]?days|period[_-]?days)$/i.test(i.key),
  );
  const holdDays = horizonInp ? zeroEval.values[horizonInp.key] : 30;
  if (!Number.isFinite(holdDays) || holdDays <= 0 || holdDays > 45) return issues;

  const initialEquityUsd = resolveTotalPortfolioEquityUsd(zeroEval.scope, marketCtx);
  if (initialEquityUsd <= 0) return issues;

  const debtKey = ["borrowUsd", "debtUsd", "borrowedUsd", "totalDebtUsd", "loanUsd"].find(
    (k) => typeof zeroEval.scope[k] === "number" && zeroEval.scope[k] > 0,
  );
  const debtUsd = debtKey ? zeroEval.scope[debtKey] : 0;
  if (debtUsd <= 0) return issues;

  const netPnlKey = Object.keys(zeroEval.computed).find((k) =>
    /^(?:net[_-]?pnl|pnl[_-]?net|net[_-]?profit|total[_-]?net[_-]?pnl|profit[_-]?net|pnl[_-]?30d)(?:[_-]?usd)?$/i.test(
      k,
    ),
  );
  let netPnlUsd: number | null =
    netPnlKey && Number.isFinite(zeroEval.computed[netPnlKey])
      ? zeroEval.computed[netPnlKey]
      : null;

  if (netPnlUsd === null) {
    for (const w of zeroEval.widgets) {
      if (w.type !== "kpi-grid") continue;
      const hit = w.items.find(
        (it) =>
          (it.format === "usd" || it.format === "usd_signed") &&
          /(?:net\s*(?:pnl|profit)|l[oợ]i\s*nhu[aậ]n\s*r[oò]ng|pnl\s*r[oò]ng)/i.test(it.label),
      );
      if (hit && Number.isFinite(hit.value)) {
        netPnlUsd = hit.value;
        break;
      }
    }
  }

  if (netPnlUsd === null) {
    const netEqKey = ["netEquityUsd", "totalEquityUsd", "totalNetEquityUsd"].find(
      (k) => typeof zeroEval.computed[k] === "number" && Number.isFinite(zeroEval.computed[k]),
    );
    if (netEqKey) {
      netPnlUsd = zeroEval.computed[netEqKey] - initialEquityUsd;
    }
  }

  if (netPnlUsd === null || !Number.isFinite(netPnlUsd) || netPnlUsd <= 0) {
    return issues;
  }

  const feeKey = Object.keys(zeroEval.computed).find((k) =>
    /^(?:lp[_-]?fees?|gross[_-]?fees?|fee[_-]?income|expected[_-]?fees?|orca[_-]?fees?)(?:[_-]?usd)?$/i.test(
      k,
    ),
  );
  const stakeKey = Object.keys(zeroEval.computed).find((k) =>
    /^(?:staking[_-]?yield|jito[_-]?yield|stake[_-]?yield|lst[_-]?yield|jito[_-]?reward)(?:[_-]?usd)?$/i.test(
      k,
    ),
  );
  const lpFeesUsd =
    feeKey && Number.isFinite(zeroEval.computed[feeKey])
      ? Math.max(0, zeroEval.computed[feeKey])
      : 0;
  const stakingYieldUsd =
    stakeKey && Number.isFinite(zeroEval.computed[stakeKey])
      ? Math.max(0, zeroEval.computed[stakeKey])
      : 0;

  const carryCeiling = Math.max(
    initialEquityUsd * 0.2,
    lpFeesUsd + stakingYieldUsd + 50,
  );

  if (netPnlUsd > carryCeiling) {
    issues.push(
      `Borrowed-equity double-count at 0% shock (${holdDays}d): netPnl ($${netPnlUsd.toFixed(0)}) exceeds plausible carry ceiling ($${carryCeiling.toFixed(0)} = max(20% equity, lpFees+stakingYield+$50)) — verify totalDebtUsd is subtracted from netEquityUsd and borrowed USDC is never added as free profit`,
    );
  }

  return issues;
}

export function detectTakeProfitPiecewiseCapIssues(
  spec: GenUiAppSpec,
  marketCtx: Record<string, number>,
  defaultEval: EvaluatedGenUiApp,
): string[] {
  const issues: string[] = [];
  const spotPrice = marketCtx.spotPrice > 0 ? marketCtx.spotPrice : 100;

  // 1. Detect tiered Take-Profit levels (tp1, tp2, ...) across inputs & computed vars
  const inputByKey = new Map(spec.inputs.map((inp) => [inp.key, inp]));
  const tierPrices = new Map<string, number>();

  for (const [key, val] of Object.entries(defaultEval.scope)) {
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) continue;
    // Skip sell-share / quantity / weight / amount vars
    if (/(?:share|weight|sell|sold|portion|alloc|qty|size|amount|usd|pnl|profit|proceeds|gain_?usd|value)/i.test(key)) {
      continue;
    }
    const tierMatch =
      /^(?:tp|take_?profit|tier)_?([1-4])(?:_?(price|target|pct|percent|gain|move|upside))?$/i.exec(
        key,
      ) ??
      /^target_?price_?([1-4])$/i.exec(key);
    if (!tierMatch) continue;

    const tierIdx = tierMatch[1];
    const suffix = (tierMatch[2] ?? "").toLowerCase();
    const inp = inputByKey.get(key);
    const isPct =
      suffix === "pct" ||
      suffix === "percent" ||
      suffix === "gain" ||
      suffix === "move" ||
      suffix === "upside" ||
      Boolean(inp?.unit && inp.unit.includes("%"));

    if (isPct) {
      if (val > 1 && val <= 500) {
        const tpPrice = spotPrice * (1 + val / 100);
        if (!tierPrices.has(tierIdx)) tierPrices.set(tierIdx, tpPrice);
      }
    } else if (val > spotPrice * 1.01) {
      tierPrices.set(tierIdx, val);
    }
  }

  if (tierPrices.size < 2) return issues;

  // 2. Skip if strategy intentionally holds an active moonbag / unsold remainder
  const moonbagInput = spec.inputs.find((inp) =>
    /moonbag|runner|hold_?rem|keep_?rem|unsold/i.test(`${inp.key} ${inp.label}`),
  );
  if (moonbagInput && moonbagInput.defaultValue > 1) return issues;
  const specNarrative = `${spec.badge} ${spec.subtitle} ${spec.notes ?? ""}`;
  if (!moonbagInput && /moonbag|runner|gi[uữ]\s*l[aạ]i\s*\d+%/i.test(specNarrative)) {
    return issues;
  }

  const sellShareInputs = spec.inputs.filter((inp) =>
    /^(?:tp_?[1-4]_?(?:sell|share|weight|portion|alloc|pct_?sold|size_?pct)|sell_?pct_?[1-4]|tranche_?[1-4]_?(?:sell|pct)|tier_?[1-4]_?(?:sell|share|weight))$/i.test(
      inp.key,
    ),
  );
  if (sellShareInputs.length >= 2) {
    const sellSum = sellShareInputs.reduce((acc, inp) => acc + inp.defaultValue, 0);
    if (sellSum > 0 && sellSum < 95) {
      return issues;
    }
  }

  const tpMaxPrice = Math.max(...tierPrices.values());
  if (!Number.isFinite(tpMaxPrice) || tpMaxPrice <= spotPrice * 1.02) {
    return issues;
  }

  const benchmarkRe =
    /hodl|spot\s*only|unhedged|lump|benchmark|hold\s*100|gi[uữ]\s*(?:th[aẳ]ng|100)|kh[oô]ng\s*ch[oố]t/i;

  const inferAxisMode = (
    axisVar: string,
    axisFmt?: GenUiValueFormat,
  ): "price" | "ratio" | "pct" => {
    if (/ratio|mult/i.test(axisVar)) return "ratio";
    if (
      axisFmt === "price" ||
      (/price/i.test(axisVar) && !/pct|percent|shock|change/i.test(axisVar))
    ) {
      return "price";
    }
    return "pct";
  };

  const priceToAxisVal = (price: number, mode: "price" | "ratio" | "pct"): number => {
    if (mode === "price") return price;
    if (mode === "ratio") return price / spotPrice;
    return ((price - spotPrice) / spotPrice) * 100;
  };

  const axisValToPrice = (axisVal: number, mode: "price" | "ratio" | "pct"): number => {
    if (mode === "price") return axisVal;
    if (mode === "ratio") return spotPrice * axisVal;
    return spotPrice * (1 + axisVal / 100);
  };

  const evalFormulaAtPrice = (
    axisVar: string,
    mode: "price" | "ratio" | "pct",
    formula: string,
    targetPrice: number,
  ): number | null => {
    const axisVal = priceToAxisVal(targetPrice, mode);
    const computedAtPt = evalComputedAtSweep(spec, marketCtx, axisVar, axisVal);
    const ptScope: Record<string, number> = {
      ...marketCtx,
      ...defaultEval.values,
      [axisVar]: axisVal,
      ...computedAtPt,
    };
    const r = evaluateSafeFormula(formula, ptScope);
    return r.ok && Number.isFinite(r.value) ? r.value : null;
  };

  const p0 = spotPrice;
  const pMid = tpMaxPrice;
  const p1 = tpMaxPrice * 1.25;
  const p2 = tpMaxPrice * 1.6;

  // 3. Check charts sweeping well above tpMaxPrice
  for (const w of spec.widgets) {
    if (w.type !== "chart") continue;
    if (!/price|shock|change|ratio|move|delta|target|exit/i.test(w.xVar)) continue;
    const mode = inferAxisMode(w.xVar, w.xFormat);
    const xMaxRes = w.xMaxFormula
      ? evaluateSafeFormula(w.xMaxFormula, defaultEval.scope)
      : { ok: true, value: w.xMax ?? 100 };
    if (!xMaxRes.ok || !Number.isFinite(xMaxRes.value)) continue;
    const maxSweptPrice = axisValToPrice(xMaxRes.value, mode);
    if (maxSweptPrice <= tpMaxPrice * 1.08) continue;

    for (const s of w.series) {
      if (benchmarkRe.test(`${s.key} ${s.label} ${s.formula}`)) continue;
      const v0 = evalFormulaAtPrice(w.xVar, mode, s.formula, p0);
      const vMid = evalFormulaAtPrice(w.xVar, mode, s.formula, pMid);
      const v1 = evalFormulaAtPrice(w.xVar, mode, s.formula, p1);
      const v2 = evalFormulaAtPrice(w.xVar, mode, s.formula, p2);
      if (v0 === null || vMid === null || v1 === null || v2 === null) continue;

      const slopeBelow = (vMid - v0) / Math.max(pMid - p0, 1e-6);
      const slopeAbove = (v2 - v1) / Math.max(p2 - p1, 1e-6);
      if (slopeBelow > 1e-6 && slopeAbove > 1e-6 && slopeAbove / slopeBelow >= 0.85) {
        issues.push(
          `Tiered Take-Profit cap missing in chart '${w.title}.${s.key}': above max TP ($${tpMaxPrice.toFixed(2)}), payoff slope remains ${Math.round((slopeAbove / slopeBelow) * 100)}% of linear unhedged HODL — use piecewise if(simPrice < tp1Price, ..., if(simPrice < tp2Price, ..., cappedTpValue))`,
        );
        return issues;
      }
    }
  }

  // 4. Also check scenario-tables sweeping well above tpMaxPrice
  for (const w of spec.widgets) {
    if (w.type !== "scenario-table" || w.rowValues.length < 2) continue;
    if (!/price|shock|change|ratio|move|delta|target|exit/i.test(w.rowVar)) continue;
    const mode = inferAxisMode(w.rowVar, w.rowLabelFormat);
    const maxRowPrice = Math.max(...w.rowValues.map((rv) => axisValToPrice(rv, mode)));
    if (maxRowPrice <= tpMaxPrice * 1.08) continue;

    for (const col of w.columns) {
      if (col.format === "price") continue;
      if (benchmarkRe.test(`${col.label} ${col.formula}`)) continue;
      if (!/pnl|profit|l[aã]i|value|gi[aá]\s*tr[iị]|roi|return/i.test(`${col.label} ${col.formula}`)) {
        continue;
      }
      const v0 = evalFormulaAtPrice(w.rowVar, mode, col.formula, p0);
      const vMid = evalFormulaAtPrice(w.rowVar, mode, col.formula, pMid);
      const v1 = evalFormulaAtPrice(w.rowVar, mode, col.formula, p1);
      const v2 = evalFormulaAtPrice(w.rowVar, mode, col.formula, p2);
      if (v0 === null || vMid === null || v1 === null || v2 === null) continue;

      const slopeBelow = (vMid - v0) / Math.max(pMid - p0, 1e-6);
      const slopeAbove = (v2 - v1) / Math.max(p2 - p1, 1e-6);
      if (slopeBelow > 1e-6 && slopeAbove > 1e-6 && slopeAbove / slopeBelow >= 0.85) {
        issues.push(
          `Tiered Take-Profit cap missing in table '${w.title}.${col.label}': above max TP ($${tpMaxPrice.toFixed(2)}), payoff slope remains ${Math.round((slopeAbove / slopeBelow) * 100)}% of linear unhedged HODL — use piecewise if(simPrice < tp1Price, ..., if(simPrice < tp2Price, ..., cappedTpValue))`,
        );
        return issues;
      }
    }
  }

  return issues;
}

export function verifyGenUiSpecMath(
  spec: GenUiAppSpec,
  pool?: SolanaPool | null,
  repaired = false,
  options?: VerifyMathOptions,
): GenUiMathAudit {
  const verifiedAt = Date.now();
  const marketCtx = buildGenUiMarketContext(pool ?? null);
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];
  const failedChecks = new Set<number>();

  // Deduplicate repeated boundary errors (e.g. same `Unknown identifier: shockPct` across 19 boundary vectors)
  // so distinct errors are never truncated out of the LLM repair feedback!
  const seenBoundarySignatures = new Set<string>();
  const pushBoundaryHardError = (signature: string, message: string) => {
    if (seenBoundarySignatures.has(signature)) return;
    seenBoundarySignatures.add(signature);
    hardErrors.push(message);
  };

  // Check 1: AST Parse & Safe Symbol Check (HARD)
  const baseValidation = validateGenUiSpec(spec, marketCtx);
  if (!baseValidation.ok) {
    failedChecks.add(1);
    for (const err of baseValidation.errors.slice(0, 6)) {
      hardErrors.push(`AST/Symbol check: ${err}`);
      seenBoundarySignatures.add(`formulaErr:${err}`);
    }
  }

  // Check 2: Multi-Point Boundary Sweep (NaN, Infinity, raw div-by-zero, domain errors at boundaries -> HARD)
  const boundaryVectors = buildBoundaryInputVectors(spec);
  const formulas = collectSpecFormulas(spec);
  const kpiSnapshots: number[][] = [];
  const computedSnapshots: number[][] = [];
  let defaultEval = evaluateGenUiApp(spec, undefined, marketCtx);

  for (let bIdx = 0; bIdx < boundaryVectors.length; bIdx += 1) {
    const vec = boundaryVectors[bIdx];
    const evalRes = evaluateGenUiApp(spec, vec.values, marketCtx);
    if (bIdx === 0) defaultEval = evalRes;

    if (evalRes.formulaErrors.length > 0) {
      failedChecks.add(2);
      const firstErr = evalRes.formulaErrors[0];
      pushBoundaryHardError(
        `formulaErr:${firstErr}`,
        `Boundary [${vec.name}] formula error: ${firstErr}`,
      );
    }

    // Guard-aware strict AST math check on ALL top-level formulas:
    // Respects short-circuit `if()` / ternary guards (e.g. `if(borrowUsd > 0, x / borrowUsd, 99)`),
    // and only diagnoses raw divisors / domain overflows when strict evaluation actually fails!
    for (const rec of formulas) {
      if (rec.sweepVar) continue;
      const strictRes = evaluateSafeFormula(rec.formula, evalRes.scope, { strict: true });
      if (!strictRes.ok) {
        failedChecks.add(2);
        let diagnosed = false;
        for (const divisor of extractRawDivisors(rec.formula)) {
          const divRes = evaluateSafeFormula(divisor, evalRes.scope);
          if (divRes.ok && divRes.value === 0) {
            pushBoundaryHardError(
              `div0:${rec.label}:${divisor}`,
              `Division-by-zero risk in ${rec.label} at [${vec.name}]: divisor '${divisor}' equals 0`,
            );
            diagnosed = true;
            break;
          }
        }
        if (!diagnosed) {
          const domainErr = detectDomainOverflowIssues(rec.formula, evalRes.scope);
          if (domainErr) {
            pushBoundaryHardError(
              `domain:${rec.label}:${domainErr.split("(")[0]}`,
              `Boundary [${vec.name}] in ${rec.label}: ${domainErr}`,
            );
            diagnosed = true;
          }
        }
        if (!diagnosed) {
          pushBoundaryHardError(
            `strict:${rec.label}:${strictRes.error}`,
            `Boundary [${vec.name}] strict math error in ${rec.label}: ${strictRes.error}`,
          );
        }
      }
    }

    // Strict check on swept formulas (scenario-table rows & chart endpoints) across ALL boundary vectors
    // so /0, sqrt(<0), log(<=0) cannot hide in sweeps or at min/max slider corners
    for (const w of spec.widgets) {
      if (w.type === "scenario-table") {
        for (const rv of w.rowValues) {
          const rowScope: Record<string, number> = { ...evalRes.scope, [w.rowVar]: rv };
          let computedSweepFailed = false;
          for (const c of spec.computed ?? []) {
            if (c.key === w.rowVar) continue;
            const cr = evaluateSafeFormula(c.formula, rowScope, { strict: true });
            if (cr.ok) {
              rowScope[c.key] = cr.value;
            } else {
              failedChecks.add(2);
              pushBoundaryHardError(
                `sweepComp:${w.rowVar}:${c.key}:${cr.error}`,
                `Boundary [${vec.name}] sweep [${w.rowVar}=${rv}] strict math error in computed.${c.key}: ${cr.error}`,
              );
              computedSweepFailed = true;
              break;
            }
          }
          if (computedSweepFailed) break;
          for (const col of w.columns) {
            const strictCol = evaluateSafeFormula(col.formula, rowScope, { strict: true });
            if (!strictCol.ok) {
              failedChecks.add(2);
              pushBoundaryHardError(
                `sweepTbl:${w.title}:${col.label}:${strictCol.error}`,
                `Boundary [${vec.name}] sweep [${w.rowVar}=${rv}] strict math error in table '${w.title}.${col.label}': ${strictCol.error}`,
              );
              break;
            }
          }
        }
      } else if (w.type === "chart") {
        const xMinRes = w.xMinFormula
          ? evaluateSafeFormula(w.xMinFormula, evalRes.scope)
          : { ok: true, value: w.xMin ?? 0 };
        const xMaxRes = w.xMaxFormula
          ? evaluateSafeFormula(w.xMaxFormula, evalRes.scope)
          : { ok: true, value: w.xMax ?? 100 };
        const lo = xMinRes.ok ? xMinRes.value : 0;
        const hi = xMaxRes.ok ? xMaxRes.value : 100;
        for (const xv of [lo, (lo + hi) / 2, hi]) {
          const ptScope: Record<string, number> = { ...evalRes.scope, [w.xVar]: xv };
          let computedSweepFailed = false;
          for (const c of spec.computed ?? []) {
            if (c.key === w.xVar) continue;
            const cr = evaluateSafeFormula(c.formula, ptScope, { strict: true });
            if (cr.ok) {
              ptScope[c.key] = cr.value;
            } else {
              failedChecks.add(2);
              pushBoundaryHardError(
                `sweepChartComp:${w.xVar}:${c.key}:${cr.error}`,
                `Boundary [${vec.name}] sweep [${w.xVar}=${xv}] strict math error in computed.${c.key}: ${cr.error}`,
              );
              computedSweepFailed = true;
              break;
            }
          }
          if (computedSweepFailed) break;
          for (const s of w.series) {
            const strictSer = evaluateSafeFormula(s.formula, ptScope, { strict: true });
            if (!strictSer.ok) {
              failedChecks.add(2);
              pushBoundaryHardError(
                `sweepChart:${w.title}:${s.key}:${strictSer.error}`,
                `Boundary [${vec.name}] sweep [${w.xVar}=${xv}] strict math error in chart '${w.title}.${s.key}': ${strictSer.error}`,
              );
              break;
            }
          }
        }
      }
    }

    // Collect numeric values for sensitivity & sanity checks
    const kpiVals: number[] = [];
    for (const w of evalRes.widgets) {
      if (w.type === "kpi-grid") {
        for (const it of w.items) {
          kpiVals.push(it.value);
          if (!Number.isFinite(it.value) || Math.abs(it.value) > MAX_ABS_VALUE) {
            failedChecks.add(5);
            pushBoundaryHardError(
              `sanityKpi:${it.label}`,
              `Sanity bound exceeded in KPI '${it.label}' at [${vec.name}]: ${it.value}`,
            );
          }
        }
      } else if (w.type === "gauge") {
        if (!Number.isFinite(w.value) || Math.abs(w.value) > MAX_ABS_VALUE) {
          failedChecks.add(5);
          pushBoundaryHardError(
            `sanityGauge:${w.label}`,
            `Sanity bound exceeded in gauge '${w.label}' at [${vec.name}]: ${w.value}`,
          );
        }
      } else if (w.type === "chart") {
        for (const pt of w.points) {
          for (const s of w.series) {
            const v = Number(pt[s.key]);
            if (!Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE) {
              failedChecks.add(5);
              pushBoundaryHardError(
                `sanityChart:${w.title}:${s.key}`,
                `Sanity bound exceeded in chart '${w.title}.${s.key}' at [${vec.name}]`,
              );
              break;
            }
          }
        }
      } else if (w.type === "scenario-table") {
        for (const row of w.rows) {
          for (const cell of row.cells) {
            if (!Number.isFinite(cell.value) || Math.abs(cell.value) > MAX_ABS_VALUE) {
              failedChecks.add(5);
              pushBoundaryHardError(
                `sanityTbl:${w.title}`,
                `Sanity bound exceeded in table '${w.title}' at [${vec.name}]`,
              );
              break;
            }
          }
        }
      } else if (w.type === "strategy-cards") {
        for (const opt of w.options) {
          const vals = [
            opt.lpWeightPct,
            opt.goldWeightPct,
            opt.usdcWeightPct,
            opt.expectedYieldUsd,
            opt.effectiveAprPct,
            opt.crashLossUsd,
            opt.swapAmountUsd,
          ];
          kpiVals.push(opt.expectedYieldUsd, opt.crashLossUsd);
          if (vals.some((v) => !Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE)) {
            failedChecks.add(5);
            pushBoundaryHardError(
              `sanityCard:${opt.name}`,
              `Sanity bound exceeded in strategy card '${opt.name}' at [${vec.name}]`,
            );
          }
          const weightSum = opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct;
          if (
            opt.lpWeightPct < -0.01 ||
            opt.goldWeightPct < -0.01 ||
            opt.usdcWeightPct < -0.01 ||
            Math.abs(weightSum - 100) > 0.5
          ) {
            failedChecks.add(5);
            pushBoundaryHardError(
              `cardWeightSum:${opt.name}`,
              `Strategy card '${opt.name}' weights must be >= 0 and sum to 100% at [${vec.name}] (got ${weightSum.toFixed(1)}%)`,
            );
          }
        }
      } else if (w.type === "historical-backtest") {
        if (
          !Number.isFinite(w.netReturnUsd) ||
          !Number.isFinite(w.maxDrawdownPct) ||
          w.inRangePct < 0 ||
          w.inRangePct > 100.01 ||
          w.maxDrawdownPct > 0.01
        ) {
          failedChecks.add(5);
          pushBoundaryHardError(
            `histBt:${w.title}`,
            `Historical backtest '${w.title}' invariant violated at [${vec.name}] (inRange=${w.inRangePct}%, maxDD=${w.maxDrawdownPct}%)`,
          );
        }
      }
    }

    kpiSnapshots.push(kpiVals);
    computedSnapshots.push(Object.values(evalRes.computed));
  }

  // Check 3: %-Unit Scale Trap, Breakdown Accounting Purity & Slippage Consistency
  const pctIssues = detectPctScaleTraps(spec, formulas);
  const mixedBreakdownIssues = detectMixedBreakdownIssues(spec, defaultEval);
  const doubleCountBreakdown = detectDoubleCountingBreakdownIssues(
    spec,
    defaultEval,
    marketCtx,
  );
  const slippageCheck = detectSlippageConsistencyIssues(
    spec,
    defaultEval,
    options?.expectedSlippagePct,
  );
  const borrowedEquityIssues = detectBorrowedEquityDoubleCountIssues(spec, marketCtx);
  softWarnings.push(
    ...doubleCountBreakdown.softWarnings.slice(0, 3),
    ...slippageCheck.softWarnings.slice(0, 2),
  );
  if (
    pctIssues.length > 0 ||
    mixedBreakdownIssues.length > 0 ||
    doubleCountBreakdown.hardErrors.length > 0 ||
    slippageCheck.hardErrors.length > 0 ||
    borrowedEquityIssues.length > 0
  ) {
    failedChecks.add(3);
    hardErrors.push(
      ...pctIssues.slice(0, 4),
      ...mixedBreakdownIssues.slice(0, 3),
      ...doubleCountBreakdown.hardErrors.slice(0, 4),
      ...slippageCheck.hardErrors.slice(0, 2),
      ...borrowedEquityIssues.slice(0, 2),
    );
  }

  // Check 4: Sensitivity, Slider Monotonicity & Live APR Headroom Check
  if (spec.inputs.length > 0 && kpiSnapshots.length >= 2) {
    const refSeries = kpiSnapshots[0].length > 0 ? kpiSnapshots : computedSnapshots;
    const base = refSeries[0] ?? [];
    let anyMoved = base.length === 0;
    for (let s = 1; s < refSeries.length && !anyMoved; s += 1) {
      const cur = refSeries[s];
      for (let idx = 0; idx < base.length; idx += 1) {
        if (Math.abs((cur[idx] ?? 0) - (base[idx] ?? 0)) > 1e-9) {
          anyMoved = true;
          break;
        }
      }
    }
    if (!anyMoved) {
      failedChecks.add(4);
      hardErrors.push(
        "Sensitivity check failed: KPI/computed outputs stay constant when inputs sweep from min to max",
      );
    }
  }

  const monotonicityCheck = detectSliderMonotonicityAndHeadroomIssues(spec, marketCtx);
  softWarnings.push(...monotonicityCheck.softWarnings.slice(0, 4));
  if (monotonicityCheck.hardErrors.length > 0) {
    failedChecks.add(4);
    hardErrors.push(...monotonicityCheck.hardErrors.slice(0, 4));
  }

  // Check 5: Financial Sanity Bounds (Health Factor > 0, Scenario Table row variance, IL <= 0 invariant, Execution Steps)
  for (const [k, v] of Object.entries(defaultEval.computed)) {
    if (HEALTH_FACTOR_RE.test(k) && v <= 0) {
      failedChecks.add(5);
      hardErrors.push(`Sanity check: ${k} must be > 0 at default inputs (got ${v})`);
    }
    if (!Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE) {
      failedChecks.add(5);
      hardErrors.push(`Sanity bound exceeded in computed.${k}: ${v}`);
    }
  }
  for (const w of defaultEval.widgets) {
    if (w.type === "kpi-grid") {
      for (const it of w.items) {
        if (HEALTH_FACTOR_RE.test(it.label) && it.value <= 0) {
          failedChecks.add(5);
          hardErrors.push(`Sanity check: KPI '${it.label}' must be > 0 at defaults (got ${it.value})`);
        }
      }
    } else if (w.type === "scenario-table" && w.rows.length >= 2) {
      const distinctRows = new Set(w.rows.map((r) => r.rowValue)).size;
      if (distinctRows >= 2) {
        const firstCells = w.rows[0].cells.map((c) => c.value);
        const anyRowDiffers = w.rows.slice(1).some((row) =>
          row.cells.some((c, idx) => Math.abs(c.value - (firstCells[idx] ?? 0)) > 1e-9),
        );
        if (!anyRowDiffers) {
          failedChecks.add(5);
          hardErrors.push(
            `Scenario table '${w.title}' produces identical values across all rows (check rowVar '${w.rowVar}')`,
          );
        }
      }
    }
  }

  const ilIssues = detectImpermanentLossInvariantIssues(spec, marketCtx, defaultEval);
  if (ilIssues.length > 0) {
    failedChecks.add(5);
    hardErrors.push(...ilIssues.slice(0, 4));
  }

  const execStepCheck = detectExecutionStepsInvariantIssues(spec, defaultEval, marketCtx);
  softWarnings.push(...execStepCheck.softWarnings.slice(0, 4));
  if (execStepCheck.hardErrors.length > 0) {
    failedChecks.add(5);
    hardErrors.push(...execStepCheck.hardErrors.slice(0, 4));
  }

  // Tiered Take-Profit regex/slope heuristic -> soft advisory warning only (never blocks verified)
  const tpCapIssues = detectTakeProfitPiecewiseCapIssues(spec, marketCtx, defaultEval);
  if (tpCapIssues.length > 0) {
    softWarnings.push(...tpCapIssues.slice(0, 2));
  }

  const dedupedHardErrors = Array.from(new Set(hardErrors)).slice(0, 10);
  const dedupedSoftWarnings = Array.from(new Set(softWarnings)).slice(0, 10);
  const checksTotal = 5;
  const checksPassed = Math.max(0, checksTotal - failedChecks.size);

  return {
    verified: dedupedHardErrors.length === 0,
    checksPassed,
    checksTotal,
    boundaryPointsTested: boundaryVectors.length,
    issues: dedupedHardErrors,
    hardErrors: dedupedHardErrors,
    softWarnings: dedupedSoftWarnings,
    repaired,
    engine: "ast-boundary-verifier-v1",
    verifiedAt,
  };
}

export function verifyAndAttachMathAudit(
  spec: GenUiAppSpec,
  pool?: SolanaPool | null,
  repaired = false,
  options?: VerifyMathOptions,
): GenUiAppSpec {
  const { spec: cleanSpec, sanitized, repairs } = sanitizeMixedBreakdownWidgets(spec);
  const mathAudit = verifyGenUiSpecMath(cleanSpec, pool, repaired || sanitized, options);
  return {
    ...cleanSpec,
    mathAudit: repairs.length > 0 ? { ...mathAudit, repairs } : mathAudit,
  };
}
