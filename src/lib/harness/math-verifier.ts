import type { GenUiAppSpec, GenUiMathAudit } from "@/lib/genui-engine";
import {
  attachAstPhysicsAudit,
  runAstPhysicsGuard,
} from "@/lib/strategy-ir/ast-guard";
import type { SolanaPool } from "@/lib/types";

export type { GenUiMathAudit };

export interface VerifyMathOptions {
  expectedSlippagePct?: number | null;
  ilKeys?: string[];
}

/**
 * Pure physical AST safety verifier (0 Regex variable-name guessing).
 * Checks schema validity, 0 NaN, 0 Infinity, 0 division-by-zero / domain errors, and IL <= 0.
 */
export function verifyGenUiSpecMath(
  spec: GenUiAppSpec,
  pool: SolanaPool | null = null,
  options?: VerifyMathOptions,
): GenUiMathAudit {
  return runAstPhysicsGuard(spec, pool, { ilKeys: options?.ilKeys });
}

export function verifyAndAttachMathAudit(
  spec: GenUiAppSpec,
  pool: SolanaPool | null = null,
  repaired = false,
  options?: VerifyMathOptions,
): GenUiAppSpec {
  const attached = attachAstPhysicsAudit(spec, pool, { ilKeys: options?.ilKeys });
  if (repaired && attached.mathAudit) {
    return { ...attached, mathAudit: { ...attached.mathAudit, repaired: true } };
  }
  return attached;
}
