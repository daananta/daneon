# Pure Quantitative Math Primitives (`src/lib/math`)

## Overview
Zero-dependency, pure mathematical helpers extracted as a leaf package to eliminate circular imports across `execution-flow`, `strategy-ir`, and `harness`.

## Interface
- `[clmm-apr.ts:CLMM_REF_CONC_20PCT]`, `[clmm-apr.ts:CLMM_APR_SMOOTH_CAP]`, `[clmm-apr.ts:CLMM_APR_ANCHOR_KNEE]`, `[clmm-apr.ts:CLMM_APR_KNEE_HEADROOM]` — Uniswap V3 / Orca / Raydium ±20% concentration benchmark (`~10.378726`) and smooth effective APR saturation constants (`260%` cap, `200%` anchor knee, `40%` knee headroom).
- `[clmm-apr.ts:computeClmmBaseWeight]` — Exact scale-invariant V3 initial base-token capital share `w_base(lowerPct, upperPct)` for `[P0*(1 - lowerPct/100), P0*(1 + upperPct/100)]`.
- `[clmm-apr.ts:computeClmmSmoothEffectiveApr]` — Computes `{ rawConcentration, relativeMultiplier, rawEffectiveAprPct, effectiveAprPct }` with C1-smooth hyperbolic APR saturation.

## Invariants
- `[clmm-apr.ts:computeClmmBaseWeight]` clamps `d` to `[0.005, 0.95]` and `u` to `[0.005, 5.0]` and returns `0.5` only if total denominator is non-finite or `<= 1e-12`.
- `[clmm-apr.ts:computeClmmSmoothEffectiveApr]` throws `RangeError` if any price is non-positive/non-finite, `lowerPrice >= upperPrice`, or `baseAprPct < 0`/non-finite; caps concentration at `50x` (`denom >= 0.04`), guarantees exact identity at ±20% for `baseApr <= 200%`, and remains strictly below `260%`.
- Pure leaf module: zero imports, zero side effects, zero runtime dependencies.

## Side Effects
- None.

## Verification
- Run: `pnpm test && pnpm run check:cycles`
