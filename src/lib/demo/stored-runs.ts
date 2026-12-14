import type { StrategyRunRecord, StrategyStepExecutionRecord } from "../strategy-runs";
import { isDemoReceipt } from "./receipt";

export const STRATEGY_RUNS_STORAGE_KEY = "daneon_strategy_runs_v1";
export const MAX_STRATEGY_RUNS = 40;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidStepRecord(v: unknown): v is StrategyStepExecutionRecord {
  if (!isPlainRecord(v)) return false;
  return (
    typeof v.stepId === "string" &&
    typeof v.stepNumber === "number" &&
    typeof v.protocol === "string" &&
    typeof v.titleVi === "string" &&
    typeof v.titleEn === "string" &&
    typeof v.amountUsd === "number" &&
    Number.isFinite(v.amountUsd) &&
    typeof v.state === "string"
  );
}

function isValidRunRecord(v: unknown): v is StrategyRunRecord {
  if (!isPlainRecord(v)) return false;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.titleVi === "string" &&
    typeof v.titleEn === "string" &&
    typeof v.baseSymbol === "string" &&
    typeof v.baseMint === "string" &&
    typeof v.capitalUsd === "number" &&
    Number.isFinite(v.capitalUsd) &&
    typeof v.entryPriceUsd === "number" &&
    Number.isFinite(v.entryPriceUsd) &&
    Array.isArray(v.steps) &&
    v.steps.every(isValidStepRecord) &&
    typeof v.createdAt === "string" &&
    typeof v.updatedAt === "string"
  );
}

export function isValidDemoRun(run: unknown): run is StrategyRunRecord {
  return isValidRunRecord(run) && run.tradingMode === "demo" &&
    (run.executionMode === "step-by-step" || run.executionMode === "batch") &&
    ["in_progress", "completed", "halted_risk", "closed"].includes(run.status) &&
    new Set(run.steps.map(step => step.stepId)).size === run.steps.length &&
    run.steps.every(step => step.stepId &&
      ["pending", "simulated", "executed", "blocked", "error"].includes(step.state) &&
      (step.demoReceipt === undefined || isDemoReceipt(step.demoReceipt)));
}

function readLegacy(storage: Storage) {
  try {
    const raw = storage.getItem(STRATEGY_RUNS_STORAGE_KEY);
    const rows: unknown = raw === null ? [] : JSON.parse(raw);
    if (Array.isArray(rows)) return { raw, rows };
  } catch {
    // A failed read is distinct from a missing key, which is a valid empty list.
  }
  return null;
}

/** v1 stores Demo and real runs together. Once v2 exists, even an empty
 * demoRuns array is authoritative. Never restore old Demo records after reset. */
export function readStoredRuns(storage: Storage, wallet: unknown) {
  const legacy = readLegacy(storage);
  const combined = wallet !== undefined && (!isPlainRecord(wallet) ||
    wallet.snapshotVersion !== undefined || wallet.demoRuns !== undefined);
  const source = combined ? (isPlainRecord(wallet) ? wallet.demoRuns : undefined) : legacy?.rows;
  const runs: StrategyRunRecord[] = [];
  const ids = new Set<string>();
  let readOnly = !Array.isArray(source) || source.length > MAX_STRATEGY_RUNS;
  if (Array.isArray(source)) {
    for (const row of source.slice(0, MAX_STRATEGY_RUNS)) {
      const legacyReal = !combined && isValidRunRecord(row) && row.tradingMode === "real";
      if ((!legacyReal && !isValidDemoRun(row)) || ids.has(row.id)) {
        readOnly = true;
        continue;
      }
      ids.add(row.id);
      runs.push(row);
    }
  }
  let historyComplete = !readOnly;
  if (combined) {
    historyComplete = !!legacy && legacy.rows.length <= MAX_STRATEGY_RUNS;
    // Bound each persisted list before merging. A balance-only write must not
    // evict a Demo run just because another list has more recent entries.
    for (const row of legacy?.rows.slice(0, MAX_STRATEGY_RUNS) ?? []) {
      if (!isValidRunRecord(row)) {
        historyComplete = false;
        continue;
      }
      if (row.tradingMode === "demo") continue;
      if (row.tradingMode !== "real" || ids.has(row.id)) {
        historyComplete = false;
        continue;
      }
      ids.add(row.id);
      runs.push(row);
    }
    runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  // If this key was unreadable or could only be partially recovered, the
  // other mode must not replace it with the subset currently on screen.
  return { strategyRuns: runs, readOnly, combined, runsRaw: historyComplete ? legacy?.raw : undefined };
}

/** A local edit to real-mode metadata has no authority over Demo records.
 * Until the first combined save, the old key has 40 slots shared by both modes. */
export function realHistoryUpdate(runs: StrategyRunRecord[], combined: boolean, raw: string | null, readOnly: boolean) {
  const demo = (r: StrategyRunRecord) => r.tradingMode === "demo";
  const prior: StrategyRunRecord[] = raw === null ? [] : JSON.parse(raw);
  const reserved = prior.filter(demo);
  // A healthy real-only list is independent of a damaged wallet. Preserve
  // legacy copies of Demo data until the wallet can be fully recovered.
  if (readOnly && reserved.length) return null;
  if (combined) return { runs, rows: runs.filter(r => r.tradingMode === "real") };
  if (JSON.stringify(reserved) !== JSON.stringify(runs.filter(demo))) return null;
  let slots = MAX_STRATEGY_RUNS - reserved.length;
  if (!slots && runs.some(r => !demo(r))) return null;
  const rows = runs.filter(r => demo(r) || slots-- > 0);
  return { runs: rows, rows };
}
