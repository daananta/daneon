import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  resolveSpecCoupledPool,
  type EvaluatedGenUiApp,
  type EvaluatedScenarioTableWidget,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { localizeGenUiSpecForLocale } from "@/lib/genui/localize-spec";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import type { PinnedElementContext } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";

export const GENUI_SPEC_HISTORY_LIMIT = 5;
export const GENUI_LOCAL_PATCH_EVENT = "daneon:genui-local-patch";

export interface GenUiSpecHistoryState {
  pastSpecs: GenUiAppSpec[];
  futureSpecs: GenUiAppSpec[];
}

export interface SpecHistoryTransition {
  nextSpec: GenUiAppSpec | null;
  history: GenUiSpecHistoryState;
}

export interface GenUiLocalPatchEventDetail {
  nodeId?: string;
  prompt: string;
  summaryVi: string;
  summaryEn: string;
  mathAudit?: GenUiAppSpec["mathAudit"] | null;
}

export function createEmptySpecHistory(): GenUiSpecHistoryState {
  return { pastSpecs: [], futureSpecs: [] };
}

function cloneGenUiSpec(spec: GenUiAppSpec): GenUiAppSpec {
  return JSON.parse(JSON.stringify(spec)) as GenUiAppSpec;
}

export function areSpecsStructurallyEqual(
  a: GenUiAppSpec | undefined,
  b: GenUiAppSpec | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Pushes `previousSpec` onto `pastSpecs` (capped at `maxSnapshots`, default 5)
 * and clears `futureSpecs` so a new edit starts a fresh forward timeline.
 */
export function pushSpecHistorySnapshot(
  history: GenUiSpecHistoryState,
  previousSpec: GenUiAppSpec,
  maxSnapshots = GENUI_SPEC_HISTORY_LIMIT
): GenUiSpecHistoryState {
  const limit = Math.max(1, Math.floor(maxSnapshots));
  const nextPast = [...history.pastSpecs, cloneGenUiSpec(previousSpec)];
  return {
    pastSpecs:
      nextPast.length > limit ? nextPast.slice(nextPast.length - limit) : nextPast,
    futureSpecs: [],
  };
}

/**
 * Restores the most recent snapshot from `pastSpecs` and saves `currentSpec`
 * onto `futureSpecs` (capped at `maxSnapshots`, default 5).
 */
export function undoSpecHistory(
  history: GenUiSpecHistoryState,
  currentSpec: GenUiAppSpec,
  maxSnapshots = GENUI_SPEC_HISTORY_LIMIT
): SpecHistoryTransition {
  if (history.pastSpecs.length === 0) {
    return { nextSpec: null, history };
  }
  const limit = Math.max(1, Math.floor(maxSnapshots));
  const targetSpec = cloneGenUiSpec(history.pastSpecs[history.pastSpecs.length - 1]);
  const nextPast = history.pastSpecs.slice(0, -1);
  const nextFuture = [cloneGenUiSpec(currentSpec), ...history.futureSpecs].slice(
    0,
    limit
  );
  return {
    nextSpec: targetSpec,
    history: {
      pastSpecs: nextPast,
      futureSpecs: nextFuture,
    },
  };
}

/**
 * Restores the next snapshot from `futureSpecs` and saves `currentSpec` back
 * onto `pastSpecs` (capped at `maxSnapshots`, default 5).
 */
export function redoSpecHistory(
  history: GenUiSpecHistoryState,
  currentSpec: GenUiAppSpec,
  maxSnapshots = GENUI_SPEC_HISTORY_LIMIT
): SpecHistoryTransition {
  if (history.futureSpecs.length === 0) {
    return { nextSpec: null, history };
  }
  const limit = Math.max(1, Math.floor(maxSnapshots));
  const targetSpec = cloneGenUiSpec(history.futureSpecs[0]);
  const nextFuture = history.futureSpecs.slice(1);
  const nextPastRaw = [...history.pastSpecs, cloneGenUiSpec(currentSpec)];
  const nextPast =
    nextPastRaw.length > limit
      ? nextPastRaw.slice(nextPastRaw.length - limit)
      : nextPastRaw;
  return {
    nextSpec: targetSpec,
    history: {
      pastSpecs: nextPast,
      futureSpecs: nextFuture,
    },
  };
}

export type PinnedGenUiTargetKind =
  | "input"
  | "kpi-item"
  | "kpi-grid"
  | "chart"
  | "scenario-table"
  | "breakdown"
  | "gauge"
  | "alert"
  | "historical-backtest"
  | "strategy-cards"
  | "holdings-audit"
  | "execution-step";

export interface PinnedGenUiTarget {
  id: string;
  kind: PinnedGenUiTargetKind;
  widgetIndex?: number;
  itemIndex?: number;
  inputKey?: string;
  stepId?: string;
  label: string;
  shortTypeLabel: string;
  formula?: string;
  currentValueText?: string;
  contextSnippet: string;
}

export type LocalGenUiPatchResult =
  | {
      applied: true;
      nextSpec: GenUiAppSpec;
      summary: string;
      summaryVi?: string;
      summaryEn?: string;
      addedShockRows?: number[];
    }
  | {
      applied: false;
    };

const PINNED_GENUI_TARGET_KINDS: ReadonlySet<PinnedGenUiTargetKind> = new Set([
  "input",
  "kpi-item",
  "kpi-grid",
  "chart",
  "scenario-table",
  "breakdown",
  "gauge",
  "alert",
  "historical-backtest",
  "strategy-cards",
  "holdings-audit",
  "execution-step",
]);

export function fromPinnedElementContext(
  ctx: PinnedElementContext
): PinnedGenUiTarget | null {
  if (!PINNED_GENUI_TARGET_KINDS.has(ctx.kind as PinnedGenUiTargetKind)) {
    return null;
  }
  return {
    id: ctx.targetId,
    kind: ctx.kind as PinnedGenUiTargetKind,
    ...(ctx.widgetIndex !== undefined ? { widgetIndex: ctx.widgetIndex } : {}),
    ...(ctx.itemIndex !== undefined ? { itemIndex: ctx.itemIndex } : {}),
    ...(ctx.inputKey ? { inputKey: ctx.inputKey } : {}),
    ...(ctx.stepId ? { stepId: ctx.stepId } : {}),
    label: ctx.label,
    shortTypeLabel: ctx.label,
    ...(ctx.formula ? { formula: ctx.formula } : {}),
    ...(ctx.currentValueText ? { currentValueText: ctx.currentValueText } : {}),
    contextSnippet: ctx.contextSnippet ?? "",
  };
}

export function toPinnedElementContext(
  nodeId: string,
  target: PinnedGenUiTarget
): PinnedElementContext {
  return {
    nodeId,
    targetId: target.id,
    kind: target.kind,
    label: target.label,
    ...(target.widgetIndex !== undefined ? { widgetIndex: target.widgetIndex } : {}),
    ...(target.itemIndex !== undefined ? { itemIndex: target.itemIndex } : {}),
    ...(target.inputKey ? { inputKey: target.inputKey } : {}),
    ...(target.stepId ? { stepId: target.stepId } : {}),
    ...(target.formula ? { formula: target.formula } : {}),
    ...(target.currentValueText ? { currentValueText: target.currentValueText } : {}),
    contextSnippet: target.contextSnippet.slice(0, 1200),
  };
}

export function buildPinnedElementEditPrompt(
  target: PinnedGenUiTarget,
  comment: string,
  isVi: boolean
): string {
  const clean = comment.trim();
  const prefix = isVi
    ? `Chỉnh sửa [${target.shortTypeLabel} · ${target.label}]`
    : `Update [${target.shortTypeLabel} · ${target.label}]`;
  return `${prefix}: ${clean}`;
}

export function getQuickCommentSuggestions(
  target: PinnedGenUiTarget,
  isVi: boolean
): string[] {
  switch (target.kind) {
    case "scenario-table":
      return isVi
        ? ["Thêm mốc -40% và +80%", "Thêm cột quy đổi VND", "Xóa dòng +30%"]
        : ["Add -40% and +80% rows", "Add % ROI column", "Remove +30% row"];
    case "kpi-item":
    case "kpi-grid":
      return isVi
        ? ["Thêm thẻ ROI quy năm (%)", "Thêm thẻ quy đổi sang VND", "Đổi tên nhãn ngắn gọn hơn"]
        : ["Add annualized ROI (%) card", "Add breakeven price card", "Shorten label"];
    case "chart":
      return isVi
        ? ["Mở rộng trục X đến ±60%", "Thêm đường cắt lỗ -15%", "Thêm đường so sánh HODL"]
        : ["Expand X axis to ±60%", "Add -15% stop-loss line", "Add HODL comparison curve"];
    case "input":
      return isVi
        ? ["Tăng giới hạn tối đa gấp đôi", "Đổi bước nhảy thành 1", "Đổi giá trị mặc định"]
        : ["Double max limit", "Set step to 1", "Change default value"];
    case "historical-backtest":
      return isVi
        ? ["Thêm cột so sánh hiệu quả theo tháng", "Thêm thẻ phí trung bình mỗi ngày"]
        : ["Add monthly return breakdown", "Add daily average fee KPI"];
    case "breakdown":
      return isVi
        ? ["Tách riêng phần phí dự kiến", "Hiển thị thêm tỷ trọng % chi tiết"]
        : ["Split out expected fees separately", "Clarify allocation labels"];
    case "execution-step":
      return isVi
        ? ["Đổi sàn DEX sang Raydium", "Thêm ghi chú trượt giá & phí mạng"]
        : ["Switch DEX to Raydium", "Add slippage & gas note"];
    default:
      return isVi
        ? ["Bổ sung thêm dữ liệu chi tiết", "Viết lại nhãn dễ hiểu hơn"]
        : ["Add more detail here", "Make this label clearer"];
  }
}

const COMPLEX_EDIT_RE =
  /(?:thêm\s*cột|cột\s*mới|add\s+(?:a\s+)?column|new\s+column|\bvnd\b|quy\s*đổi|công\s*thức|formula|đường\s*(?:cắt\s*lỗ|chốt\s*lời|so\s*sánh|hodl)|stop[\s-]*loss|take[\s-]*profit|add\s+(?:a\s+)?(?:curve|line|series|card|kpi|slider|alert)|thêm\s*(?:thẻ|đường|biểu\s*đồ|thanh\s*trượt|cảnh\s*báo|bước|chỉ\s*số|tỷ\s*lệ)|so\s*sánh\s*với|compare\s+with|tách\s*riêng|giải\s*thích|explain|roi|sharpe|breakeven|hòa\s*vốn)/i;

function extractRenameTarget(comment: string): string | null {
  const quoted = comment.match(
    /(?:đổi\s*(?:tên|nhãn|tiêu\s*đề)\s*(?:thành|sang|là|:)?|rename\s*(?:label|title)?\s*(?:to|as|:)?)\s*["“”'`]([^"“”'`]{1,64})["“”'`]/i
  );
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const bare = comment.match(
    /^(?:đổi\s*(?:tên|nhãn|tiêu\s*đề)\s*(?:thành|sang|là)|rename\s*(?:label|title)?\s*to)\s+([^\n.;]{2,56})$/i
  );
  if (bare?.[1]?.trim()) {
    const candidate = bare[1].trim();
    if (!/(?:ngắn\s*gọn|dễ\s*hiểu|clearer|shorter|better)/i.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

function parseNumericTokens(text: string): number[] {
  const matches = text.match(/[-−–+]?\d+(?:[.,]\d+)?/g) ?? [];
  const nums: number[] = [];
  for (const raw of matches) {
    const normalized = raw
      .replace(/[−–]/g, "-")
      .replace(/,(?=\d{3}\b)/g, "")
      .replace(",", ".");
    const val = Number(normalized);
    if (Number.isFinite(val)) nums.push(val);
  }
  return nums;
}

function parsePercentValues(text: string): number[] {
  const matches = text.match(/[-−–+]?\s*\d+(?:\.\d+)?\s*%/g) ?? [];
  const out: number[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[−–]/g, "-").replace(/\s+/g, "").replace(/%$/, "");
    const val = Number(cleaned);
    if (Number.isFinite(val)) out.push(val);
  }
  return out;
}

function resolveEffectivePoolForSpec(
  spec: GenUiAppSpec,
  pool: SolanaPool | null
): SolanaPool | null {
  return resolveSpecCoupledPool(spec, pool).pool;
}

function selectKeyScenarioCellIndices(
  table: EvaluatedScenarioTableWidget
): number[] {
  const cols = table.columns;
  if (cols.length <= 3) {
    return cols.map((_, idx) => idx);
  }
  const chosen = new Set<number>();

  // 1. Price column
  const priceIdx = cols.findIndex(
    (c) => c.format === "price" || /^(?:giá|price)\b/i.test(c.label)
  );
  if (priceIdx >= 0) chosen.add(priceIdx);

  // 2. Primary PnL / LP Net / LP+Fees / Net Value column
  const pnlIdx = cols.findIndex(
    (c, idx) =>
      !chosen.has(idx) &&
      /\bpnl\b|lãi\s*\/\s*lỗ|lời\s*\/\s*lỗ|lợi\s*nhuận|lp\s*(?:ròng|net|\+)|net\s*(?:pnl|profit|equity)|vốn\s*ròng/i.test(
        c.label
      )
  );
  if (pnlIdx >= 0) chosen.add(pnlIdx);

  // 3. Risk / Health / Return column (prioritize HF -> LTV -> ROI -> vs Spot)
  const riskMatchers: RegExp[] = [
    /\bhf\b|health\s*factor|sức\s*khỏe/i,
    /\bltv\b/i,
    /\broi\b|lợi\s*suất/i,
    /(?:so\s*với|\bvs\b)/i,
  ];
  for (const re of riskMatchers) {
    if (chosen.size >= 3) break;
    const matchIdx = cols.findIndex((c, idx) => !chosen.has(idx) && re.test(c.label));
    if (matchIdx >= 0) {
      chosen.add(matchIdx);
      break;
    }
  }

  for (let i = 0; i < cols.length && chosen.size < 3; i += 1) {
    chosen.add(i);
  }

  return Array.from(chosen).sort((a, b) => a - b);
}

function formatShockRowLabel(
  rowValue: number,
  rowLabelFormatted: string,
  rowVar: string
): string {
  const trimmed = rowLabelFormatted.trim();
  if (trimmed.includes("%")) return trimmed;
  if (/shock|pct|percent|change|move/i.test(rowVar)) {
    return `${rowValue > 0 ? "+" : ""}${rowValue.toFixed(1)}%`;
  }
  return trimmed || `${rowValue > 0 ? "+" : ""}${rowValue}%`;
}

function findEvaluatedScenarioTable(
  evaluated: EvaluatedGenUiApp,
  preferredWidgetIndex?: number
): EvaluatedScenarioTableWidget | null {
  if (preferredWidgetIndex !== undefined) {
    const candidate = evaluated.widgets[preferredWidgetIndex];
    if (candidate && candidate.type === "scenario-table") {
      return candidate;
    }
  }
  const first = evaluated.widgets.find(
    (w): w is EvaluatedScenarioTableWidget => w.type === "scenario-table"
  );
  return first ?? null;
}

export function formatEvaluatedShockRowsOutcome(
  evaluated: EvaluatedGenUiApp,
  targetRowValues: number[],
  preferredWidgetIndex?: number
): string | null {
  const table = findEvaluatedScenarioTable(evaluated, preferredWidgetIndex);
  if (!table || table.rows.length === 0 || targetRowValues.length === 0) {
    return null;
  }
  const selectedColIndices = selectKeyScenarioCellIndices(table);
  const parts: string[] = [];

  for (const targetRv of targetRowValues.slice(0, 2)) {
    const row = table.rows.find((r) => Math.abs(r.rowValue - targetRv) < 0.05);
    if (!row) continue;
    const rowLabel = formatShockRowLabel(
      row.rowValue,
      row.rowLabelFormatted,
      table.rowVar
    );
    const metricBits = selectedColIndices
      .map((colIdx) => {
        const col = table.columns[colIdx];
        const cell = row.cells[colIdx];
        if (!col || !cell) return null;
        return `${col.label} ${cell.formatted}`;
      })
      .filter((s): s is string => Boolean(s));
    if (metricBits.length > 0) {
      parts.push(`${rowLabel}: ${metricBits.join(" · ")}`);
    } else {
      parts.push(rowLabel);
    }
  }

  return parts.length > 0 ? parts.join(" | ") : null;
}

function buildAddedShockRowsSummaryText(
  normalized: GenUiAppSpec,
  addedRowValues: number[],
  pool: SolanaPool | null,
  isVi: boolean,
  preferredWidgetIndex?: number,
  values?: Record<string, number>
): string {
  const localized = localizeGenUiSpecForLocale(normalized, isVi ? "vi" : "en");
  const evaluated = evaluateGenUiApp(
    localized,
    values,
    buildGenUiMarketContext(resolveEffectivePoolForSpec(normalized, pool))
  );
  const outcome = formatEvaluatedShockRowsOutcome(
    evaluated,
    addedRowValues,
    preferredWidgetIndex
  );
  const addedText = addedRowValues
    .map((v) => `${v > 0 ? "+" : ""}${v}%`)
    .join(", ");
  if (outcome) {
    if (addedRowValues.length === 1) {
      return isVi
        ? `Đã thêm dòng sốc ${outcome}`
        : `Added shock row ${outcome}`;
    }
    return isVi
      ? `Đã thêm dòng sốc ${addedText} (${outcome})`
      : `Added shock rows ${addedText} (${outcome})`;
  }
  return isVi
    ? `Đã thêm dòng sốc ${addedText}`
    : `Added shock row(s): ${addedText}`;
}

function finalizeLocalPatch(
  originalSpec: GenUiAppSpec,
  candidateSpec: GenUiAppSpec,
  pool: SolanaPool | null,
  summary:
    | string
    | ((normalized: GenUiAppSpec, evaluated: EvaluatedGenUiApp) => {
        summary: string;
        summaryVi?: string;
        summaryEn?: string;
        addedShockRows?: number[];
      }),
  values?: Record<string, number>
): LocalGenUiPatchResult {
  const { strategySource: _droppedSource, ...patchedWithoutIrSource } = candidateSpec;
  void _droppedSource;
  const normalized = parseAndNormalizeGenUiAppSpec(patchedWithoutIrSource);
  if (!normalized) return { applied: false };

  const effectivePool = resolveEffectivePoolForSpec(originalSpec, pool);
  const marketCtx = buildGenUiMarketContext(effectivePool);
  const evaluated = evaluateGenUiApp(normalized, values, marketCtx);
  if (evaluated.formulaErrors.length > 0) return { applied: false };

  const audited = verifyAndAttachMathAudit(
    normalized,
    effectivePool,
    Boolean(originalSpec.mathAudit?.repaired)
  );
  const preservedSemantic = originalSpec.mathAudit?.semanticFidelity;
  const nextSpec: GenUiAppSpec =
    preservedSemantic && audited.mathAudit
      ? {
          ...audited,
          mathAudit: {
            ...audited.mathAudit,
            semanticFidelity: preservedSemantic,
          },
        }
      : audited;

  if (typeof summary === "function") {
    const resolved = summary(nextSpec, evaluated);
    return {
      applied: true,
      nextSpec,
      summary: resolved.summary,
      ...(resolved.summaryVi ? { summaryVi: resolved.summaryVi } : {}),
      ...(resolved.summaryEn ? { summaryEn: resolved.summaryEn } : {}),
      ...(resolved.addedShockRows ? { addedShockRows: resolved.addedShockRows } : {}),
    };
  }

  return { applied: true, nextSpec, summary };
}

/**
 * Deterministic 0ms / 0-LLM-token patcher for safe, unambiguous element edits
 * (adding/removing shock rows, adjusting slider bounds/step, renaming labels,
 * expanding chart X bounds, switching LP DEX protocol). Any request that needs
 * new formulas, columns, series, or analytical reasoning returns `{ applied: false }`
 * so the caller escalates cleanly to surgical LLM `update_genui`.
 */
export function tryApplyLocalGenUiPatch(
  spec: GenUiAppSpec,
  target: PinnedGenUiTarget,
  rawComment: string,
  pool: SolanaPool | null,
  isVi: boolean,
  values?: Record<string, number>
): LocalGenUiPatchResult {
  const comment = rawComment.trim();
  if (!comment || COMPLEX_EDIT_RE.test(comment)) {
    return { applied: false };
  }

  const clone: GenUiAppSpec = JSON.parse(JSON.stringify(spec)) as GenUiAppSpec;
  const renameTo = extractRenameTarget(comment);

  // 1. Scenario Table local patches (add/remove rows, remove column, rename title)
  if (target.kind === "scenario-table" && target.widgetIndex !== undefined) {
    const w = clone.widgets[target.widgetIndex];
    if (!w || w.type !== "scenario-table") return { applied: false };

    if (renameTo) {
      w.title = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi tiêu đề bảng thành "${renameTo}"` : `Renamed table to "${renameTo}"`
      );
    }

    const isPctShockTable =
      w.rowLabelFormat === "pct" ||
      w.rowLabelFormat === "pct_signed" ||
      /shock|pct|percent|change|move/i.test(w.rowVar);

    const isAddRow =
      /(?:thêm|bổ\s*sung|chèn|cho\s*thêm|\badd\b|\binsert\b|\binclude\b)/i.test(comment) &&
      /(?:dòng(?:\s*sốc)?|hàng|mốc(?:\s*sốc)?|sốc|kịch\s*bản|row|shock|%|level)/i.test(comment) &&
      !/(?:xóa|bỏ|ẩn|\bremove\b|\bdelete\b)/i.test(comment);
    if (isAddRow) {
      const explicitPcts = parsePercentValues(comment);
      const rawRowNums =
        explicitPcts.length > 0
          ? explicitPcts
          : isPctShockTable
            ? parseNumericTokens(comment)
            : [];
      const pcts = rawRowNums.filter((n) => n >= -95 && n <= 500);
      if (pcts.length > 0) {
        const existingRows = w.rowValues;
        const merged = Array.from(new Set([...existingRows, ...pcts]))
          .sort((a, b) => a - b)
          .slice(0, 16);
        const addedRows = Array.from(
          new Set(
            pcts.filter(
              (p) =>
                !existingRows.some((rv) => Math.abs(rv - p) < 0.05) &&
                merged.some((rv) => Math.abs(rv - p) < 0.05)
            )
          )
        ).sort((a, b) => a - b);
        if (merged.length > existingRows.length && addedRows.length > 0) {
          w.rowValues = merged;
          const tableIdx = target.widgetIndex;
          return finalizeLocalPatch(
            spec,
            clone,
            pool,
            (nextSpec) => {
              const summaryVi = buildAddedShockRowsSummaryText(
                nextSpec,
                addedRows,
                pool,
                true,
                tableIdx,
                values
              );
              const summaryEn = buildAddedShockRowsSummaryText(
                nextSpec,
                addedRows,
                pool,
                false,
                tableIdx,
                values
              );
              return {
                summary: isVi ? summaryVi : summaryEn,
                summaryVi,
                summaryEn,
                addedShockRows: addedRows,
              };
            },
            values
          );
        }
      }
    }

    const isRemoveRow =
      /(?:xóa|bỏ|ẩn|\bremove\b|\bdelete\b|\bdrop\b)/i.test(comment) &&
      /(?:dòng(?:\s*sốc)?|hàng|mốc(?:\s*sốc)?|sốc|kịch\s*bản|row|shock|%)/i.test(comment) &&
      !/(?:cột|\bcolumn\b|\bcol\b)/i.test(comment);
    if (isRemoveRow) {
      const explicitPcts = parsePercentValues(comment);
      const pcts =
        explicitPcts.length > 0
          ? explicitPcts
          : isPctShockTable
            ? parseNumericTokens(comment)
            : [];
      if (pcts.length > 0) {
        const nextRows = w.rowValues.filter(
          (rv) => !pcts.some((p) => Math.abs(rv - p) < 0.05)
        );
        if (nextRows.length >= 2 && nextRows.length < w.rowValues.length) {
          w.rowValues = nextRows;
          const removedText = pcts.map((v) => `${v > 0 ? "+" : ""}${v}%`).join(", ");
          return finalizeLocalPatch(
            spec,
            clone,
            pool,
            isVi ? `Đã xóa dòng sốc ${removedText}` : `Removed shock row(s): ${removedText}`
          );
        }
      }
    }

    const isRemoveCol =
      /(?:xóa|bỏ|ẩn|\bremove\b|\bdelete\b|\bhide\b)/i.test(comment) &&
      /(?:cột|\bcolumn\b|\bcol\b)/i.test(comment);
    if (isRemoveCol && w.columns.length > 1) {
      const lowerComment = comment.toLowerCase();
      const idx = w.columns.findIndex((c) => {
        const lbl = c.label.toLowerCase().trim();
        return lbl.length >= 2 && lowerComment.includes(lbl);
      });
      if (idx >= 0) {
        const removedLabel = w.columns[idx].label;
        w.columns.splice(idx, 1);
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi ? `Đã ẩn cột "${removedLabel}"` : `Removed column "${removedLabel}"`
        );
      }
    }

    return { applied: false };
  }

  // 2. Slider / Input local patches (double max, set max/min/step/default, rename)
  if (target.kind === "input" && target.inputKey) {
    const inp = clone.inputs.find((i) => i.key === target.inputKey);
    if (!inp) return { applied: false };

    if (renameTo) {
      inp.label = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi tên thông số thành "${renameTo}"` : `Renamed parameter to "${renameTo}"`
      );
    }

    if (/(?:gấp\s*đôi|nhân\s*2|x2|\bdouble\b)/i.test(comment) && /(?:tối\s*đa|trần|\bmax\b|giới\s*hạn)/i.test(comment)) {
      const nextMax = Math.max(inp.max * 2, inp.min + Math.max(inp.step, 1));
      inp.max = nextMax;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi
          ? `Đã tăng giới hạn tối đa ${inp.label} lên ${nextMax.toLocaleString("en-US")}`
          : `Doubled ${inp.label} max to ${nextMax.toLocaleString("en-US")}`
      );
    }

    const nums = parseNumericTokens(comment);
    if (nums.length === 1) {
      const num = nums[0];
      if (/(?:tối\s*đa|trần|\bmax\b|giới\s*hạn\s*trên)/i.test(comment) && num > inp.min) {
        inp.max = num;
        if (inp.defaultValue > inp.max) inp.defaultValue = inp.max;
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi
            ? `Đã đặt giới hạn tối đa ${inp.label} = ${num.toLocaleString("en-US")}`
            : `Updated ${inp.label} max to ${num.toLocaleString("en-US")}`
        );
      }
      if (/(?:tối\s*thiểu|sàn|\bmin\b|giới\s*hạn\s*dưới)/i.test(comment) && num < inp.max) {
        inp.min = num;
        if (inp.defaultValue < inp.min) inp.defaultValue = inp.min;
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi
            ? `Đã đặt giới hạn tối thiểu ${inp.label} = ${num.toLocaleString("en-US")}`
            : `Updated ${inp.label} min to ${num.toLocaleString("en-US")}`
        );
      }
      if (/(?:bước\s*nhảy|\bstep\b)/i.test(comment) && num > 0 && num <= inp.max - inp.min) {
        inp.step = num;
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi ? `Đã đặt bước nhảy ${inp.label} = ${num}` : `Updated ${inp.label} step to ${num}`
        );
      }
      if (/(?:mặc\s*định|\bdefault\b)/i.test(comment)) {
        if (num > inp.max) inp.max = num;
        if (num < inp.min) inp.min = num;
        inp.defaultValue = num;
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi
            ? `Đã đặt mặc định ${inp.label} = ${num.toLocaleString("en-US")}`
            : `Updated ${inp.label} default to ${num.toLocaleString("en-US")}`
        );
      }
    }

    return { applied: false };
  }

  // 3. KPI Item local patches (rename / remove card)
  if (
    target.kind === "kpi-item" &&
    target.widgetIndex !== undefined &&
    target.itemIndex !== undefined
  ) {
    const w = clone.widgets[target.widgetIndex];
    if (!w || w.type !== "kpi-grid" || !w.items[target.itemIndex]) {
      return { applied: false };
    }
    if (renameTo) {
      w.items[target.itemIndex].label = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi nhãn thẻ thành "${renameTo}"` : `Renamed card to "${renameTo}"`
      );
    }
    if (
      /(?:xóa|ẩn|bỏ|\bremove\b|\bdelete\b|\bhide\b)/i.test(comment) &&
      /(?:thẻ|ô|chỉ\s*số|card|kpi|item|này|this)/i.test(comment) &&
      w.items.length > 1
    ) {
      const removed = w.items[target.itemIndex].label;
      w.items.splice(target.itemIndex, 1);
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã ẩn thẻ "${removed}"` : `Removed KPI card "${removed}"`
      );
    }
    return { applied: false };
  }

  // 4. Chart local patches (expand/update X-axis range or rename title)
  if (target.kind === "chart" && target.widgetIndex !== undefined) {
    const w = clone.widgets[target.widgetIndex];
    if (!w || w.type !== "chart") return { applied: false };

    if (renameTo) {
      w.title = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi tiêu đề biểu đồ thành "${renameTo}"` : `Renamed chart to "${renameTo}"`
      );
    }

    const symBound = comment.match(/(?:trục\s*x|x[\s-]*axis|biên|mở\s*rộng|expand)[^0-9±+-]{0,20}±\s*(\d{1,3})\s*%?/i);
    if (symBound?.[1]) {
      const span = Math.min(200, Math.max(10, Number(symBound[1])));
      w.xMin = -span;
      w.xMax = span;
      delete w.xMinFormula;
      delete w.xMaxFormula;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã mở rộng trục X biểu đồ thành ±${span}%` : `Expanded chart X axis to ±${span}%`
      );
    }

    const asymBound = comment.match(
      /(?:trục\s*x|x[\s-]*axis)[^-+0-9]{0,20}([-+]?\d{1,3})\s*%?\s*(?:đến|tới|to|-|–|->)\s*([-+]?\d{1,3})\s*%?/i
    );
    if (asymBound?.[1] && asymBound?.[2]) {
      const a = Number(asymBound[1]);
      const b = Number(asymBound[2]);
      if (Number.isFinite(a) && Number.isFinite(b) && a < b) {
        w.xMin = a;
        w.xMax = b;
        delete w.xMinFormula;
        delete w.xMaxFormula;
        return finalizeLocalPatch(
          spec,
          clone,
          pool,
          isVi ? `Đã đổi trục X biểu đồ sang ${a}%..+${b}%` : `Updated chart X axis to ${a}%..+${b}%`
        );
      }
    }

    return { applied: false };
  }

  // 5. Execution Step local patches (switch LP DEX protocol or rename title)
  if (target.kind === "execution-step" && target.stepId && clone.executionSteps) {
    const step = clone.executionSteps.find((s) => s.id === target.stepId);
    if (!step) return { applied: false };

    if (renameTo) {
      step.title = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi tên bước thành "${renameTo}"` : `Renamed step to "${renameTo}"`
      );
    }

    const dexSwitch = comment.match(
      /(?:đổi|chuyển|\bswitch\b|\bchange\b|\buse\b).{0,32}\b(orca|raydium|meteora)\b/i
    );
    if (dexSwitch?.[1] && (step.action === "lp" || step.protocol === "orca" || step.protocol === "raydium" || step.protocol === "meteora")) {
      const prevProto = step.protocol;
      const nextProto = dexSwitch[1].toLowerCase() as "orca" | "raydium" | "meteora";
      const displayDex =
        nextProto === "orca" ? "Orca" : nextProto === "raydium" ? "Raydium" : "Meteora";
      const displayVenue =
        nextProto === "orca"
          ? "Orca Whirlpool"
          : nextProto === "raydium"
            ? "Raydium CLMM"
            : "Meteora DLMM";
      const pairBaseUpper = step.inputSymbol.trim().toUpperCase();
      const replaceDexText = (txt: string): string =>
        txt
          .replace(/\b(?:Orca\s+Whirlpool|Raydium\s+CLMM|Meteora\s+DLMM)\b/gi, displayVenue)
          .replace(/(?<!\/)\b(Orca|Raydium|Meteora)\b(?!\/)/gi, (match) =>
            match.toUpperCase() === pairBaseUpper && prevProto !== match.toLowerCase()
              ? match
              : displayDex,
          )
          .replace(/\bWhirlpool\b/gi, nextProto === "orca" ? "Whirlpool" : nextProto === "raydium" ? "CLMM" : "DLMM");
      step.protocol = nextProto;
      step.title = replaceDexText(step.title);
      if (step.subtitle) {
        step.subtitle = replaceDexText(step.subtitle);
      }
      // Keep tab badge, subtitle, notes, sliders, widgets, and paired prep-swap 100% synced with the new LP DEX
      clone.badge = replaceDexText(clone.badge);
      clone.subtitle = replaceDexText(clone.subtitle);
      if (clone.notes) {
        clone.notes = replaceDexText(clone.notes);
      }
      for (const inp of clone.inputs) {
        inp.label = replaceDexText(inp.label);
      }
      for (const w of clone.widgets) {
        if ("title" in w && typeof w.title === "string") {
          w.title = replaceDexText(w.title);
        }
        if (w.type === "kpi-grid") {
          for (const it of w.items) {
            it.label = replaceDexText(it.label);
            if (it.subtitle) it.subtitle = replaceDexText(it.subtitle);
          }
        } else if (w.type === "breakdown") {
          for (const it of w.items) {
            it.label = replaceDexText(it.label);
          }
        } else if (w.type === "chart") {
          for (const s of w.series) {
            s.label = replaceDexText(s.label);
          }
        } else if (w.type === "scenario-table") {
          for (const col of w.columns) {
            col.label = replaceDexText(col.label);
          }
        } else if (w.type === "alert") {
          w.message = replaceDexText(w.message);
        } else if (w.type === "gauge") {
          w.label = replaceDexText(w.label);
          if (w.caption) w.caption = replaceDexText(w.caption);
        }
      }
      for (const otherStep of clone.executionSteps) {
        if (otherStep.id !== step.id && otherStep.feedsLpStepId === step.id) {
          otherStep.title = replaceDexText(otherStep.title);
          if (otherStep.subtitle) {
            otherStep.subtitle = replaceDexText(otherStep.subtitle);
          }
        }
      }
      if (clone.executionEdges) {
        for (const edge of clone.executionEdges) {
          if (edge.label) edge.label = replaceDexText(edge.label);
          if (edge.conditionLabel) edge.conditionLabel = replaceDexText(edge.conditionLabel);
        }
      }
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi bước LP sang ${displayDex}` : `Switched LP step to ${displayDex}`
      );
    }

    return { applied: false };
  }

  // 6. Generic title/label rename for other widget kinds
  if (renameTo && target.widgetIndex !== undefined) {
    const w = clone.widgets[target.widgetIndex];
    if (w && "title" in w && typeof w.title === "string") {
      w.title = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi tiêu đề thành "${renameTo}"` : `Renamed section to "${renameTo}"`
      );
    }
    if (w && w.type === "gauge") {
      w.label = renameTo;
      return finalizeLocalPatch(
        spec,
        clone,
        pool,
        isVi ? `Đã đổi nhãn thành "${renameTo}"` : `Renamed gauge to "${renameTo}"`
      );
    }
  }

  return { applied: false };
}

export const applyLocalElementPatch = tryApplyLocalGenUiPatch;

const NON_SHOCK_STRATEGY_PROMPT_RE =
  /(?:backtest|kamino|jito|orca|raydium|meteora|paxg|tái\s*cân\s*bằng|rebalance|kiểm\s*toán|\baudit\b|\bwallet\b|(?<!\S)ví\b|so\s*sánh|compare|chiến\s*lược|strategy|\bdca\b|phương\s*án|options?|\bltv\b|đòn\s*bẩy|leverage|swap|hoán\s*đổi|chốt\s*lời|cắt\s*lỗ)/i;

/**
 * Detects an unambiguous direct chat prompt targeting an active GenUI app's
 * scenario-table shock rows (e.g. "thêm dòng sốc -55%" or "add -35% shock row")
 * so `RightAiChatPane` can execute it in 0ms with grounded shock-row values.
 */
export function detectDirectShockRowTarget(
  spec: GenUiAppSpec,
  rawPrompt: string,
  isVi: boolean
): PinnedGenUiTarget | null {
  const comment = rawPrompt.trim();
  if (!comment || comment.length > 140) return null;
  if (COMPLEX_EDIT_RE.test(comment) || NON_SHOCK_STRATEGY_PROMPT_RE.test(comment)) {
    return null;
  }
  const hasRowVerb =
    /(?:thêm|bổ\s*sung|chèn|cho\s*thêm|xóa|bỏ|ẩn|\badd\b|\binsert\b|\binclude\b|\bremove\b|\bdelete\b|\bdrop\b)/i.test(
      comment
    );
  const hasShockRowNoun =
    /(?:dòng(?:\s*sốc)?|hàng|mốc(?:\s*sốc)?|sốc|kịch\s*bản|\brow\b|\bshock\b|\blevel\b)/i.test(
      comment
    );
  if (!hasRowVerb || !hasShockRowNoun) return null;

  const pcts = parsePercentValues(comment);
  const nums = pcts.length > 0 ? pcts : parseNumericTokens(comment);
  if (!nums.some((n) => n >= -95 && n <= 500)) return null;

  const tableIdx = spec.widgets.findIndex((w) => w.type === "scenario-table");
  if (tableIdx < 0) return null;
  const tableWidget = spec.widgets[tableIdx];
  if (!tableWidget || tableWidget.type !== "scenario-table") return null;

  return {
    id: `widget:${tableIdx}`,
    kind: "scenario-table",
    widgetIndex: tableIdx,
    label: tableWidget.title,
    shortTypeLabel: isVi ? "Bảng sốc giá" : "Shock Table",
    contextSnippet: "{}",
  };
}

function replyContainsNumericValue(reply: string, targetValue: number): boolean {
  const absTarget = Math.abs(targetValue);
  if (!Number.isFinite(absTarget)) return false;
  const tokens = reply.match(/[-−–+]?\$?\d+(?:,\d{3})*(?:\.\d+)?/g) ?? [];
  const tol = Math.max(0.05, absTarget * 0.02);
  for (const tok of tokens) {
    const cleaned = tok.replace(/[−–]/g, "-").replace(/[$,]/g, "");
    const val = Number(cleaned);
    if (!Number.isFinite(val)) continue;
    if (Math.abs(Math.abs(val) - absTarget) <= tol) {
      if (absTarget >= 1 && targetValue < 0 && tok.includes("+")) continue;
      if (absTarget >= 1 && targetValue > 0 && cleaned.startsWith("-")) continue;
      return true;
    }
  }
  return false;
}

function replyMentionsShockPct(reply: string, rv: number): boolean {
  const absRaw = Math.abs(rv) % 1 === 0 ? String(Math.abs(rv)) : Math.abs(rv).toFixed(1);
  const absEscaped = absRaw.replace(".", "\\.");
  const signPattern = rv < 0 ? "[-−–]\\s*" : rv > 0 ? "\\+?\\s*" : "";
  const re = new RegExp(`(?<!\\d)${signPattern}${absEscaped}(?:\\.0+)?\\s*%`);
  return re.test(reply);
}

/**
 * Grounds an LLM `update_genui` confirmation reply whenever a shock row was
 * added to a `scenario-table` widget so the chat pane ALWAYS reports the exact
 * computed metrics of the newly added shock row(s) — NEVER quoting the 0% spot row.
 */
export function groundShockRowUpdateReply(params: {
  prevSpec?: GenUiAppSpec;
  nextSpec: GenUiAppSpec;
  prompt: string;
  reply: string;
  pool: SolanaPool | null;
  isVi: boolean;
  values?: Record<string, number>;
}): {
  reply: string;
  textVi?: string;
  textEn?: string;
  groundedShockRows: number[];
} {
  const { prevSpec, nextSpec, prompt, reply, pool, isVi, values } = params;

  // HARD GUARD: ONLY ground shock-row updates when genuinely editing an EXISTING spec!
  // Never hijack or overwrite an AI reply when the user just created a brand-new strategy.
  if (!prevSpec) {
    return { reply, groundedShockRows: [] };
  }

  const requestedPcts = parsePercentValues(prompt).filter(
    (n) => n >= -95 && n <= 500
  );
  const promptAsksAddShockRow =
    /(?:thêm|bổ\s*sung|chèn|cho\s*thêm|\badd\b|\binsert\b|\binclude\b)/i.test(
      prompt
    ) &&
    /(?:dòng(?:\s*sốc)?|hàng|mốc(?:\s*sốc)?|sốc|kịch\s*bản|\brow\b|\bshock\b|\blevel\b|%)/i.test(
      prompt
    );

  let matchedTableIdx: number | undefined;
  const addedRowSet = new Set<number>();

  const prevTables = (prevSpec.widgets ?? []).filter(
    (w) => w.type === "scenario-table"
  );
  let nextTableOrdinal = 0;
  for (let wi = 0; wi < nextSpec.widgets.length; wi += 1) {
    const w = nextSpec.widgets[wi];
    if (w.type !== "scenario-table") continue;
    const prevTable = prevTables[nextTableOrdinal];
    nextTableOrdinal += 1;
    const prevVals = prevTable ? prevTable.rowValues : [];
    // If the previous spec had no matching scenario table, only trigger if the user explicitly asked to add a shock row.
    if (prevVals.length === 0 && !promptAsksAddShockRow) {
      continue;
    }
    const diffRows = w.rowValues.filter(
      (rv) => !prevVals.some((pv) => Math.abs(pv - rv) < 0.05)
    );
    // If every single row differs (completely new table/strategy) and user did not ask to add a shock row, do not hijack.
    if (
      prevVals.length > 0 &&
      diffRows.length === w.rowValues.length &&
      !promptAsksAddShockRow
    ) {
      continue;
    }
    for (const rv of diffRows) {
      // Ignore 0% baseline unless explicitly requested in the prompt
      if (Math.abs(rv) < 0.05 && !requestedPcts.some((p) => Math.abs(p) < 0.05)) {
        continue;
      }
      addedRowSet.add(rv);
      if (matchedTableIdx === undefined) matchedTableIdx = wi;
    }
    if (addedRowSet.size === 0 && promptAsksAddShockRow && requestedPcts.length > 0) {
      for (const reqP of requestedPcts) {
        if (Math.abs(reqP) < 0.05) continue;
        const found = w.rowValues.find((rv) => Math.abs(rv - reqP) < 0.05);
        if (found !== undefined) {
          addedRowSet.add(found);
          if (matchedTableIdx === undefined) matchedTableIdx = wi;
        }
      }
    }
  }

  const addedRows = Array.from(addedRowSet).sort((a, b) => a - b);
  if (addedRows.length === 0) {
    return { reply, groundedShockRows: [] };
  }

  const summaryVi = buildAddedShockRowsSummaryText(
    nextSpec,
    addedRows,
    pool,
    true,
    matchedTableIdx,
    values
  );
  const summaryEn = buildAddedShockRowsSummaryText(
    nextSpec,
    addedRows,
    pool,
    false,
    matchedTableIdx,
    values
  );

  // Verify whether the incoming LLM reply ALREADY grounds the added shock row accurately
  const localizedNext = localizeGenUiSpecForLocale(
    nextSpec,
    isVi ? "vi" : "en"
  );
  const evaluated = evaluateGenUiApp(
    localizedNext,
    values,
    buildGenUiMarketContext(resolveEffectivePoolForSpec(nextSpec, pool))
  );
  const table = findEvaluatedScenarioTable(evaluated, matchedTableIdx);
  let replyQuotesSpotBaseline = false;
  if (table) {
    const spotRow = table.rows.find((r) => Math.abs(r.rowValue) < 0.05);
    const keyColIndices = selectKeyScenarioCellIndices(table);
    const addedRowsAccurateInReply = addedRows.slice(0, 2).every((rv) => {
      if (!replyMentionsShockPct(reply, rv)) return false;
      const row = table.rows.find((r) => Math.abs(r.rowValue - rv) < 0.05);
      if (!row) return false;
      const distinctRowVals = keyColIndices
        .map((idx) => ({
          val: row.cells[idx]?.value,
          spotVal: spotRow?.cells[idx]?.value,
        }))
        .filter(
          (entry): entry is { val: number; spotVal: number | undefined } =>
            typeof entry.val === "number" && Number.isFinite(entry.val)
        )
        .filter(
          ({ val, spotVal }) =>
            spotVal === undefined ||
            Math.abs(val - spotVal) > Math.max(0.05, Math.abs(spotVal) * 0.02)
        );
      if (distinctRowVals.length === 0) return true;
      return distinctRowVals.some(({ val }) => replyContainsNumericValue(reply, val));
    });

    if (spotRow) {
      const addedRowObjs = addedRows
        .map((rv) => table.rows.find((r) => Math.abs(r.rowValue - rv) < 0.05))
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      replyQuotesSpotBaseline = keyColIndices.some((idx) => {
        const spotVal = spotRow.cells[idx]?.value;
        if (typeof spotVal !== "number" || !Number.isFinite(spotVal) || Math.abs(spotVal) < 0.5) {
          return false;
        }
        const matchesAnyAddedRow = addedRowObjs.some((r) => {
          const rvVal = r.cells[idx]?.value;
          return (
            typeof rvVal === "number" &&
            Math.abs(rvVal - spotVal) <= Math.max(0.05, Math.abs(spotVal) * 0.02)
          );
        });
        return !matchesAnyAddedRow && replyContainsNumericValue(reply, spotVal);
      });
    }

    if (addedRowsAccurateInReply && !replyQuotesSpotBaseline) {
      return { reply, groundedShockRows: addedRows };
    }
  }

  const hasExtraNonShockEdit = COMPLEX_EDIT_RE.test(prompt);
  const outcome = formatEvaluatedShockRowsOutcome(
    evaluated,
    addedRows,
    matchedTableIdx
  );
  if (
    hasExtraNonShockEdit &&
    outcome &&
    reply.trim().length > 0 &&
    !replyQuotesSpotBaseline &&
    !reply.includes("0.0%") &&
    !reply.includes("0%")
  ) {
    // Keep LLM's explanation of the companion edit (e.g. new VND column) while
    // grounding the exact computed numbers of the added shock row.
    const cleanBase = reply.trim().replace(/[.\s]+$/, "");
    const outcomeVi =
      formatEvaluatedShockRowsOutcome(
        evaluateGenUiApp(
          localizeGenUiSpecForLocale(nextSpec, "vi"),
          values,
          buildGenUiMarketContext(resolveEffectivePoolForSpec(nextSpec, pool))
        ),
        addedRows,
        matchedTableIdx
      ) ?? outcome;
    const outcomeEn =
      formatEvaluatedShockRowsOutcome(
        evaluateGenUiApp(
          localizeGenUiSpecForLocale(nextSpec, "en"),
          values,
          buildGenUiMarketContext(resolveEffectivePoolForSpec(nextSpec, pool))
        ),
        addedRows,
        matchedTableIdx
      ) ?? outcome;
    const finalReply = `${cleanBase} (${outcome}).`;
    return {
      reply: finalReply,
      ...(isVi
        ? { textVi: `${cleanBase} (${outcomeVi}).` }
        : { textEn: `${cleanBase} (${outcomeEn}).` }),
      groundedShockRows: addedRows,
    };
  }

  return {
    reply: `${isVi ? summaryVi : summaryEn}.`,
    textVi: `${summaryVi}.`,
    textEn: `${summaryEn}.`,
    groundedShockRows: addedRows,
  };
}
