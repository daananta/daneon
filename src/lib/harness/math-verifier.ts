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
import type { SolanaPool } from "@/lib/types";

export type { GenUiMathAudit };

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

function detectPctScaleTraps(spec: GenUiAppSpec, formulas: FormulaRecord[]): string[] {
  const issues: string[] = [];
  const pctInputKeys = new Set<string>();

  for (const inp of spec.inputs) {
    const isPctUnit = Boolean(inp.unit && inp.unit.includes("%"));
    const isPctName = PCT_INPUT_NAME_RE.test(inp.key) || inp.label.includes("%");
    if ((isPctUnit || isPctName) && inp.max > 1.5) {
      pctInputKeys.add(inp.key);
    }
  }

  if (pctInputKeys.size === 0) return issues;

  for (const rec of formulas) {
    const expr = rec.formula;
    const hasPctScaling =
      /\/\s*(?:100|1200|36500|10000)\b|\*\s*0\.0(?:1|0\d*)\b/.test(expr);

    for (const pctKey of pctInputKeys) {
      const idRe = new RegExp(`\\b${pctKey}\\b`);
      if (!idRe.test(expr)) continue;

      // Trap A: Compounding / growth factor `1 + pctVar` or `1 - pctVar` without `/ 100`
      const growthTrapRe = new RegExp(
        `\\b1\\s*[+-]\\s*${pctKey}\\b(?!\\s*\\/\\s*(?:100|1200|36500|10000)\\b)`,
      );
      if (growthTrapRe.test(expr)) {
        issues.push(
          `%-scale trap in ${rec.label}: '${pctKey}' (0..100%) used in '1 +/- ${pctKey}' without '/ 100' ("${expr}")`,
        );
        continue;
      }

      // Trap B: Direct multiplication with a non-percentage target without `/ 100`
      if (!rec.targetIsPct) {
        const mulTrapRe = new RegExp(
          `(?:\\*\\s*${pctKey}\\b|\\b${pctKey}\\s*\\*)`,
        );
        if (mulTrapRe.test(expr) && !hasPctScaling) {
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

function sanitizeMixedBreakdownWidgets(spec: GenUiAppSpec): {
  spec: GenUiAppSpec;
  sanitized: boolean;
} {
  let sanitized = false;
  const nextWidgets: GenUiWidgetSpec[] = spec.widgets.map((w) => {
    if (w.type !== "breakdown" || w.items.length < 2) return w;
    const vndItems = w.items.filter((it) => it.format === "vnd");
    const usdItems = w.items.filter((it) => isUsdBreakdownFormat(it.format));
    const otherItems = w.items.filter(
      (it) => it.format !== "vnd" && !isUsdBreakdownFormat(it.format),
    );

    if (vndItems.length === 0 || (usdItems.length === 0 && otherItems.length === 0)) {
      return w;
    }

    sanitized = true;
    // Keep the primary currency group (prefer USD on tie since DeFi models are USD-native)
    if (usdItems.length > 0 && usdItems.length >= vndItems.length) {
      return { ...w, items: usdItems };
    }
    if (vndItems.length > usdItems.length && vndItems.length >= otherItems.length) {
      return { ...w, items: vndItems };
    }
    if (usdItems.length > 0) {
      return { ...w, items: usdItems };
    }
    return { ...w, items: otherItems };
  });

  return sanitized ? { spec: { ...spec, widgets: nextWidgets }, sanitized: true } : { spec, sanitized: false };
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

      const vNeg30 = byShock.get(-30) ?? 0;
      const vZero = byShock.get(0) ?? 0;
      const vPos30 = byShock.get(30) ?? 0;
      const bothZeroAt30 = Math.abs(vNeg30) < 0.01 && Math.abs(vPos30) < 0.01;
      const crashZeroWhenEntryZero = Math.abs(vZero) < 0.01 && Math.abs(vNeg30) < 0.01;

      if (bothZeroAt30 || crashZeroWhenEntryZero) {
        issues.push(
          `Impermanent Loss invariant violated in computed.${ilKey}: IL cannot be 0% during a ±30% price shock (got ${vNeg30.toFixed(2)} at -30%, ${vPos30.toFixed(2)} at +30%)`,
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

export function verifyGenUiSpecMath(
  spec: GenUiAppSpec,
  pool?: SolanaPool | null,
  repaired = false,
): GenUiMathAudit {
  const verifiedAt = Date.now();
  const marketCtx = buildGenUiMarketContext(pool ?? null);
  const issues: string[] = [];
  const failedChecks = new Set<number>();

  // Check 1: AST Parse & Safe Symbol Check
  const baseValidation = validateGenUiSpec(spec, marketCtx);
  if (!baseValidation.ok) {
    failedChecks.add(1);
    for (const err of baseValidation.errors.slice(0, 6)) {
      issues.push(`AST/Symbol check: ${err}`);
    }
  }

  // Check 2: Multi-Point Boundary Sweep (NaN, Infinity, raw div-by-zero at boundaries)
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
      issues.push(`Boundary [${vec.name}] formula error: ${evalRes.formulaErrors[0]}`);
    }

    // Check raw divisors & domain overflows on top-level formulas
    for (const rec of formulas) {
      if (rec.sweepVar) continue;
      for (const divisor of extractRawDivisors(rec.formula)) {
        const divRes = evaluateSafeFormula(divisor, evalRes.scope);
        if (divRes.ok && divRes.value === 0) {
          failedChecks.add(2);
          issues.push(
            `Division-by-zero risk in ${rec.label} at [${vec.name}]: divisor '${divisor}' equals 0`,
          );
          break;
        }
      }
      const domainErr = detectDomainOverflowIssues(rec.formula, evalRes.scope);
      if (domainErr) {
        failedChecks.add(2);
        issues.push(`Boundary [${vec.name}] in ${rec.label}: ${domainErr}`);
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
            issues.push(`Sanity bound exceeded in KPI '${it.label}' at [${vec.name}]: ${it.value}`);
          }
        }
      } else if (w.type === "gauge") {
        if (!Number.isFinite(w.value) || Math.abs(w.value) > MAX_ABS_VALUE) {
          failedChecks.add(5);
          issues.push(`Sanity bound exceeded in gauge '${w.label}' at [${vec.name}]: ${w.value}`);
        }
      } else if (w.type === "chart") {
        for (const pt of w.points) {
          for (const s of w.series) {
            const v = Number(pt[s.key]);
            if (!Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE) {
              failedChecks.add(5);
              issues.push(`Sanity bound exceeded in chart '${w.title}.${s.key}' at [${vec.name}]`);
              break;
            }
          }
        }
      } else if (w.type === "scenario-table") {
        for (const row of w.rows) {
          for (const cell of row.cells) {
            if (!Number.isFinite(cell.value) || Math.abs(cell.value) > MAX_ABS_VALUE) {
              failedChecks.add(5);
              issues.push(`Sanity bound exceeded in table '${w.title}' at [${vec.name}]`);
              break;
            }
          }
        }
      }
    }

    kpiSnapshots.push(kpiVals);
    computedSnapshots.push(Object.values(evalRes.computed));
  }

  // Check 3: %-Unit Scale Trap & Mixed-Unit Breakdown Detector
  const pctIssues = detectPctScaleTraps(spec, formulas);
  const mixedBreakdownIssues = detectMixedBreakdownIssues(spec, defaultEval);
  if (pctIssues.length > 0 || mixedBreakdownIssues.length > 0) {
    failedChecks.add(3);
    issues.push(...pctIssues.slice(0, 6), ...mixedBreakdownIssues.slice(0, 4));
  }

  // Check 4: Sensitivity / Non-Dead Formula Check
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
      issues.push(
        "Sensitivity check failed: KPI/computed outputs stay constant when inputs sweep from min to max",
      );
    }
  }

  // Check 5: Financial Sanity Bounds (Health Factor > 0, Scenario Table row variance, IL <= 0 invariant)
  for (const [k, v] of Object.entries(defaultEval.computed)) {
    if (HEALTH_FACTOR_RE.test(k) && v <= 0) {
      failedChecks.add(5);
      issues.push(`Sanity check: ${k} must be > 0 at default inputs (got ${v})`);
    }
    if (!Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE) {
      failedChecks.add(5);
      issues.push(`Sanity bound exceeded in computed.${k}: ${v}`);
    }
  }
  for (const w of defaultEval.widgets) {
    if (w.type === "kpi-grid") {
      for (const it of w.items) {
        if (HEALTH_FACTOR_RE.test(it.label) && it.value <= 0) {
          failedChecks.add(5);
          issues.push(`Sanity check: KPI '${it.label}' must be > 0 at defaults (got ${it.value})`);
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
          issues.push(
            `Scenario table '${w.title}' produces identical values across all rows (check rowVar '${w.rowVar}')`,
          );
        }
      }
    }
  }

  const ilIssues = detectImpermanentLossInvariantIssues(spec, marketCtx, defaultEval);
  if (ilIssues.length > 0) {
    failedChecks.add(5);
    issues.push(...ilIssues.slice(0, 4));
  }

  const dedupedIssues = Array.from(new Set(issues)).slice(0, 10);
  const checksTotal = 5;
  const checksPassed = Math.max(0, checksTotal - failedChecks.size);

  return {
    verified: dedupedIssues.length === 0,
    checksPassed,
    checksTotal,
    boundaryPointsTested: boundaryVectors.length,
    issues: dedupedIssues,
    repaired,
    engine: "ast-boundary-verifier-v1",
    verifiedAt,
  };
}

export function verifyAndAttachMathAudit(
  spec: GenUiAppSpec,
  pool?: SolanaPool | null,
  repaired = false,
): GenUiAppSpec {
  const { spec: cleanSpec, sanitized } = sanitizeMixedBreakdownWidgets(spec);
  const mathAudit = verifyGenUiSpecMath(cleanSpec, pool, repaired || sanitized);
  return {
    ...cleanSpec,
    mathAudit,
  };
}
