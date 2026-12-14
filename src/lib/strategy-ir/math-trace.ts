import { evaluateSafeFormula, type GenUiAppSpec } from "../genui-engine";
import { extractIdentifiers } from "./computed-compactor";

type Calculation = { key: string; value: number; formula: string };
type Operand = { key: string; value: number; label?: string; unit?: string; changed?: boolean };

/** Follow the exact formula selected in the UI. Only attest a row we can reproduce
 * strictly, including its transitive operands, in the current scope. */
export function traceKpi(spec: GenUiAppSpec, scope: Record<string, number>, formula: string, value: number) {
  const equations = new Map(spec.computed?.map(c => [c.key, c.formula]));
  if (equations.size !== (spec.computed?.length ?? 0)) return null;
  const inputs = new Map(spec.inputs.map(i => [i.key, i]));
  const operands: Operand[] = [], calculations: Calculation[] = [];
  const visiting = new Set<string>(), seen = new Set<string>();

  function walk(expr: string, expected: number): boolean {
    const check = evaluateSafeFormula(expr, scope, { strict: true });
    if (!check.ok || check.domainWarnings?.length || !Number.isFinite(expected) || check.value !== expected) return false;
    for (const key of extractIdentifiers(expr)) {
      if (seen.has(key) || !Object.hasOwn(scope, key)) continue;
      if (visiting.has(key) || !Number.isFinite(scope[key])) return false;
      visiting.add(key);
      const equation = equations.get(key);
      if (equation !== undefined) {
        if (!walk(equation, scope[key])) return false;
        calculations.push({ key, value: scope[key], formula: equation });
      } else {
        const input = inputs.get(key);
        operands.push({ key, value: scope[key], label: input?.label, unit: input?.unit,
          changed: input ? scope[key] !== input.defaultValue : undefined });
      }
      visiting.delete(key);
      seen.add(key);
    }
    return true;
  }
  if (!walk(formula, value)) return null;
  const root = equations.get(formula.trim()) ?? formula;
  const substituted = root.replace(/\b[A-Za-z_]\w*\b/g, key =>
    Object.hasOwn(scope, key) && Number.isFinite(scope[key]) ? "(" + String(scope[key]) + ")" : key);
  return { root, substituted, operands, calculations: calculations.reverse() };
}
