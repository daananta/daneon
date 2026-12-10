import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import type { PinnedElementContext } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";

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
    }
  | {
      applied: false;
    };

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

function finalizeLocalPatch(
  originalSpec: GenUiAppSpec,
  candidateSpec: GenUiAppSpec,
  pool: SolanaPool | null,
  summary: string
): LocalGenUiPatchResult {
  const normalized = parseAndNormalizeGenUiAppSpec(candidateSpec);
  if (!normalized) return { applied: false };

  const evaluated = evaluateGenUiApp(
    normalized,
    undefined,
    buildGenUiMarketContext(pool)
  );
  if (evaluated.formulaErrors.length > 0) return { applied: false };

  const audited = verifyAndAttachMathAudit(
    normalized,
    pool,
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
  isVi: boolean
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
        const merged = Array.from(new Set([...w.rowValues, ...pcts]))
          .sort((a, b) => a - b)
          .slice(0, 16);
        if (merged.length > w.rowValues.length) {
          w.rowValues = merged;
          const addedText = pcts.map((v) => `${v > 0 ? "+" : ""}${v}%`).join(", ");
          return finalizeLocalPatch(
            spec,
            clone,
            pool,
            isVi ? `Đã thêm dòng sốc ${addedText}` : `Added shock row(s): ${addedText}`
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
