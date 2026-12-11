import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  validateGenUiSpec,
  type GenUiAppSpec,
  type GenUiMathAudit,
} from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";

const MAX_PHYSICAL_VALUE = 1e15;

export interface AstGuardOptions {
  /** Optional explicit computed keys that represent Impermanent Loss (must be <= 0). */
  ilKeys?: string[];
  /** Optional structured protocol/economic warnings attached by `economic-guard.ts`. */
  softWarnings?: string[];
}

function buildTestVectors(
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
          name: `${inp.key}=min`,
          values: { ...defaults, [inp.key]: inp.min },
        });
      }
      if (inp.max !== inp.defaultValue) {
        vectors.push({
          name: `${inp.key}=max`,
          values: { ...defaults, [inp.key]: inp.max },
        });
      }
    }
  }
  return vectors;
}

/**
 * Ultra-lean physical math guard (~140 LOC, ZERO regex variable-name guessing).
 * Checks strictly physical mathematical invariants across defaults & all input boundaries:
 * 1. Zod schema & AST parse validity
 * 2. Zero formula evaluation errors / division by zero / negative sqrt / non-positive log
 * 3. Zero NaN, Infinity, or astronomical overflow (> 1e15) across computed & widget outputs
 * 4. Impermanent Loss (explicit `ilKeys` or `*_ilUsd` / `*_ilPct` / `ilUsd` / `ilPct`) is ALWAYS <= 0
 */
export function runAstPhysicsGuard(
  spec: GenUiAppSpec,
  pool: SolanaPool | null,
  options?: AstGuardOptions,
): GenUiMathAudit {
  const marketCtx = buildGenUiMarketContext(pool);
  const hardErrors: string[] = [];
  const softWarnings: string[] = [...(options?.softWarnings ?? [])];

  const schemaRes = validateGenUiSpec(spec, marketCtx);
  if (!schemaRes.ok) {
    for (const err of schemaRes.errors.slice(0, 6)) {
      hardErrors.push(`schema: ${err}`);
    }
  }
  for (const inp of spec.inputs) {
    if (inp.min > inp.max || inp.defaultValue < inp.min || inp.defaultValue > inp.max) {
      if (hardErrors.length < 8) {
        hardErrors.push(`input "${inp.key}" bounds invalid (${inp.min} <= ${inp.defaultValue} <= ${inp.max})`);
      }
    }
  }

  let edgesClean = true;
  if (spec.executionEdges && spec.executionEdges.length > 0) {
    const stepIds = new Set((spec.executionSteps ?? []).map((s) => s.id));
    for (const edge of spec.executionEdges) {
      if (edge.from !== WALLET_ROOT_NODE_ID && !stepIds.has(edge.from)) {
        edgesClean = false;
        if (hardErrors.length < 8) hardErrors.push(`edge "${edge.id}" references missing source step "${edge.from}"`);
      }
      if (!stepIds.has(edge.to)) {
        edgesClean = false;
        if (hardErrors.length < 8) hardErrors.push(`edge "${edge.id}" references missing target step "${edge.to}"`);
      }
    }
  }

  const vectors = buildTestVectors(spec);
  let domainClean = true;
  let finiteClean = true;
  let ilClean = true;
  let widgetClean = true;

  const explicitIlSet = new Set(options?.ilKeys ?? []);

  for (const vec of vectors) {
    const ev = evaluateGenUiApp(spec, vec.values, marketCtx);
    if (ev.formulaErrors.length > 0) {
      domainClean = false;
      if (hardErrors.length < 8) {
        hardErrors.push(`[${vec.name}] formula error: ${ev.formulaErrors[0]}`);
      }
    }
    if (ev.domainWarnings.length > 0) {
      domainClean = false;
      if (hardErrors.length < 8) {
        hardErrors.push(`[${vec.name}] math domain error: ${ev.domainWarnings[0]}`);
      }
    }

    for (const [k, v] of Object.entries(ev.computed)) {
      if (!Number.isFinite(v) || Math.abs(v) > MAX_PHYSICAL_VALUE) {
        finiteClean = false;
        if (hardErrors.length < 8) {
          hardErrors.push(`[${vec.name}] computed.${k} non-finite or overflow (${v})`);
        }
      }
      const isKnownIlKey =
        explicitIlSet.has(k) ||
        k === "ilUsd" ||
        k === "ilPct" ||
        k.endsWith("_ilUsd") ||
        k.endsWith("_ilPct");
      if (isKnownIlKey && v > 1e-6) {
        ilClean = false;
        if (hardErrors.length < 8) {
          hardErrors.push(`[${vec.name}] IL physics violation: ${k} = ${v} > 0`);
        }
      }
    }

    for (const w of ev.widgets) {
      if (w.type === "kpi-grid") {
        for (const it of w.items) {
          if (!Number.isFinite(it.value) || Math.abs(it.value) > MAX_PHYSICAL_VALUE) {
            widgetClean = false;
            if (hardErrors.length < 8) {
              hardErrors.push(`[${vec.name}] kpi "${it.label}" non-finite (${it.value})`);
            }
          }
        }
      } else if (w.type === "scenario-table") {
        for (const row of w.rows) {
          for (const cell of row.cells) {
            if (!Number.isFinite(cell.value) || Math.abs(cell.value) > MAX_PHYSICAL_VALUE) {
              widgetClean = false;
              if (hardErrors.length < 8) {
                hardErrors.push(`[${vec.name}] table "${w.title}" non-finite cell`);
              }
            }
          }
        }
      } else if (w.type === "strategy-cards") {
        for (const opt of w.options) {
          const sum = opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct;
          if (!Number.isFinite(sum) || Math.abs(sum - 100) > 1.5) {
            widgetClean = false;
            if (hardErrors.length < 8) {
              hardErrors.push(
                `[${vec.name}] strategy-cards option "${opt.name}" weights sum to ${sum.toFixed(1)}% (must sum to 100%)`,
              );
            }
          }
        }
      }
    }
  }

  const checks = [schemaRes.ok && edgesClean, domainClean, finiteClean, ilClean, widgetClean];
  const checksPassed = checks.filter(Boolean).length;

  return {
    verified: hardErrors.length === 0,
    checksPassed,
    checksTotal: checks.length,
    boundaryPointsTested: vectors.length,
    issues: hardErrors,
    hardErrors,
    softWarnings,
    repaired: false,
    engine: "ast-boundary-verifier-v1",
    verifiedAt: Date.now(),
  };
}

export function attachAstPhysicsAudit(
  spec: GenUiAppSpec,
  pool: SolanaPool | null,
  options?: AstGuardOptions,
): GenUiAppSpec {
  const mathAudit = runAstPhysicsGuard(spec, pool, options);
  return { ...spec, mathAudit };
}
