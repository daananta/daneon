"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { graphlib, layout as dagreLayout } from "@dagrejs/dagre";
import { EyeOff, Maximize2, Minimize2 } from "lucide-react";
import {
  WALLET_ROOT_NODE_ID,
  type ExecutionFlowGraph,
  type ExecutionGraphEdge,
  type ExecutionGraphNode,
  type ExecutionGraphTopology,
} from "@/lib/execution-graph";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";

export type GraphNodeRunStatus =
  | "idle"
  | "ready"
  | "running"
  | "executed"
  | "pending"
  | "blocked"
  | "error";

export interface StrategyFlowGraphProps {
  graph: ExecutionFlowGraph;
  stepStatusById: Record<string, GraphNodeRunStatus>;
  hoveredStepId: string | null;
  focusedStepId: string | null;
  locale: "vi" | "en";
  expanded?: boolean;
  /** When true, Graph sits in a fixed header pane above a scrollable step list */
  pinned?: boolean;
  onToggleExpanded?: () => void;
  onHoverStep: (stepId: string | null) => void;
  onSelectStep: (stepId: string) => void;
  onHideGraph?: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface PositionedNode {
  node: ExecutionGraphNode;
  x: number; // top-left x
  y: number; // top-left y
  cx: number;
  cy: number;
  width: number;
  height: number;
}

interface EdgePillLayout {
  edgeId: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RoutedEdge {
  edge: ExecutionGraphEdge;
  path: string;
  isLoopArc: boolean;
  isStateEffect: boolean;
  isSlConditional: boolean;
  samplePoints: Point[];
  pill: EdgePillLayout | null;
}

interface DagreLayoutResult {
  rankdir: "LR" | "TB";
  nodes: PositionedNode[];
  edges: RoutedEdge[];
  vbX: number;
  vbY: number;
  vbW: number;
  vbH: number;
}

type ArrowTone = "neutral" | "split" | "up" | "hover" | "accent" | "amber" | "coral" | "protect";

const STEP_NODE_WIDTH = 196;
const STEP_NODE_HEIGHT = 62;
const WALLET_NODE_WIDTH = 126;
const WALLET_NODE_HEIGHT = 52;
const PILL_HEIGHT = 20;
const MAX_PILL_CHARS = 34;

const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USDS", "USD"]);

const PROTOCOL_SHORT_LABELS: Record<ExecutionProtocol, string> = {
  "solana-audit": "Solana RPC",
  jupiter: "Jupiter",
  orca: "Orca",
  raydium: "Raydium",
  meteora: "Meteora",
  kamino: "Kamino",
  jito: "Jito",
  reserve: "USDC",
};

const TOPOLOGY_LABELS: Record<ExecutionGraphTopology, { vi: string; en: string }> = {
  "fan-out": { vi: "Phân nhánh chữ Y", en: "Fan-out" },
  diamond: { vi: "Hợp lưu", en: "Diamond" },
  conditional: { vi: "Điều kiện", en: "Conditional" },
  loop: { vi: "Vòng lặp", en: "Loop" },
  linear: { vi: "Tuyến tính", en: "Linear" },
  complex: { vi: "Đa nhánh", en: "Complex" },
};

const ARROW_TONE_COLORS: Record<ArrowTone, string> = {
  neutral: "#585d69",
  split: "#6a7080",
  up: "#89c26e",
  hover: "#cfd2d8",
  accent: "#7aa7e8",
  amber: "#d99b43",
  coral: "#de6a4f",
  protect: "#4fb8a6",
};

function isStableSym(symbol: string | undefined): boolean {
  if (!symbol) return false;
  return STABLE_SYMBOLS.has(symbol.trim().toUpperCase());
}

function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}$${(abs / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (abs >= 1_000) {
    return `${sign}$${(abs / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (abs >= 10) {
    return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  }
  if (abs >= 1) {
    return `${sign}$${Number(abs.toFixed(1))}`;
  }
  return "$0";
}

function formatCompactQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return "0";
  if (qty >= 10_000) {
    return `${(qty / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (qty >= 100) return String(Math.round(qty));
  if (qty >= 1) return Number(qty.toFixed(2)).toString();
  return Number(qty.toFixed(3)).toString();
}

function formatSharePct(pct: number): string {
  if (!Number.isFinite(pct)) return "0%";
  const rounded = Math.round(pct * 10) / 10;
  return `${Math.abs(rounded - Math.round(rounded)) < 0.05 ? Math.round(rounded) : rounded}%`;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function estimateSansPx(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    if ("ilIjtfr1.,:;!|'\"()[]/\\ ".includes(ch)) {
      units += 0.36;
    } else if ("MWmw@%→←↔—–".includes(ch)) {
      units += 0.86;
    } else if ((ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9")) {
      units += 0.68;
    } else {
      units += 0.58;
    }
  }
  return units * fontSize;
}

function estimateMonoPx(text: string, fontSize: number): number {
  return text.length * fontSize * 0.62;
}

function resolveNodeProtocolBadge(node: ExecutionGraphNode, isVi: boolean): string {
  if (!node.protocol) return "";
  if (node.protocol === "reserve") {
    const text = `${node.title} ${node.subtitle ?? ""}`.toLowerCase();
    if (text.includes("marginfi")) return "marginfi";
    if (text.includes("drift")) return "Drift";
    const sym = (node.outputSymbol || node.inputSymbol || "").trim();
    if (sym && sym.length <= 10) return sym;
    return isVi ? "Ví" : "Reserve";
  }
  return PROTOCOL_SHORT_LABELS[node.protocol];
}

function cleanProtocolSuffix(title: string): string {
  return title
    .trim()
    .replace(
      /\s+(?:qua|via|trên|on|từ|from)\s+(?:Jupiter(?:\s+v6)?|Orca(?:\s+Whirlpool)?|Raydium(?:\s+CLMM)?|Meteora(?:\s+DLMM)?|Kamino(?:\s+Lend)?|Jito(?:\s+Stake\s+Pool)?|marginfi|Drift)\s*(?:\(0x\))?\s*$/i,
      ""
    )
    .replace(
      /\s*\((?:Orca(?:\s+Whirlpool)?|Raydium(?:\s+CLMM)?|Meteora(?:\s+DLMM)?|Kamino(?:\s+Lend)?|Jito|Marinade|BlazeStake)\)\s*$/i,
      ""
    )
    .trim();
}

function truncateToWidth(text: string, maxPx: number, fontSize: number): string {
  const clean = text.trim();
  if (!clean) return "";
  if (estimateSansPx(clean, fontSize) <= maxPx) return clean;
  const ellipsisPx = estimateSansPx("…", fontSize);
  const budgetPx = Math.max(10, maxPx - ellipsisPx);
  let cut = clean.length - 1;
  while (cut > 1 && estimateSansPx(clean.slice(0, cut).trimEnd(), fontSize) > budgetPx) {
    cut -= 1;
  }
  return `${clean.slice(0, Math.max(1, cut)).trimEnd()}…`;
}

function truncateTitleWordAware(
  text: string,
  maxPx: number,
  fontSize: number,
  maxChars = 26
): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (!clean) return "";
  if (clean.length <= maxChars && estimateSansPx(clean, fontSize) <= maxPx) {
    return clean;
  }

  const ellipsisPx = estimateSansPx("…", fontSize);
  const budgetPx = Math.max(24, maxPx - ellipsisPx);
  let cut = Math.min(clean.length, Math.max(1, maxChars - 1));
  while (cut > 1 && estimateSansPx(clean.slice(0, cut).trimEnd(), fontSize) > budgetPx) {
    cut -= 1;
  }

  let candidate = clean.slice(0, cut);
  if (
    cut < clean.length &&
    !/\s/.test(clean[cut]) &&
    !/\s/.test(candidate[candidate.length - 1] ?? "")
  ) {
    const lastSpace = candidate.lastIndexOf(" ");
    if (lastSpace >= Math.floor(cut * 0.55)) {
      candidate = candidate.slice(0, lastSpace);
    }
  }

  const trimmed = candidate.trimEnd().replace(/[-–—,.;:/(·]+$/, "").trimEnd();
  return `${trimmed || clean.slice(0, Math.max(1, cut)).trimEnd()}…`;
}

function estimatePillWidth(text: string, edgeKind: ExecutionGraphEdge["kind"], minWidth: number): number {
  const isSans =
    edgeKind === "conditional" || edgeKind === "loop-back" || edgeKind === "repay-target";
  const textPx = isSans ? estimateSansPx(text, 10.5) : estimateMonoPx(text, 10.5);
  return Math.max(minWidth, Math.ceil(textPx + 18));
}

function formatNodeMetric(node: ExecutionGraphNode): string {
  if (node.kind === "wallet-root") {
    return formatCompactUsd(node.amountUsd);
  }
  const hasTokenNative =
    typeof node.tokenAmountUi === "number" &&
    Number.isFinite(node.tokenAmountUi) &&
    node.tokenAmountUi > 0 &&
    Boolean(node.tokenAmountUnit) &&
    !isStableSym(node.tokenAmountUnit) &&
    (node.actionKind === "stake" ||
      node.actionKind === "unstake" ||
      node.actionKind === "sell" ||
      node.actionKind === "kamino-supply" ||
      node.actionKind === "kamino-repay" ||
      node.amountUsd < 1);

  if (hasTokenNative && node.tokenAmountUi && node.tokenAmountUnit) {
    return truncateText(
      `${formatCompactQty(node.tokenAmountUi)} ${node.tokenAmountUnit.trim()}`,
      12
    );
  }
  return formatCompactUsd(node.amountUsd);
}

export function formatEdgePillText(edge: ExecutionGraphEdge, isVi: boolean): string | null {
  const hasPct = typeof edge.sharePct === "number" && Number.isFinite(edge.sharePct) && edge.sharePct > 0;
  const hasUsd = typeof edge.amountUsd === "number" && Number.isFinite(edge.amountUsd) && edge.amountUsd >= 1;
  const cleanLabel = edge.label?.trim() || "";

  // 1. Recursive loop arc
  if (edge.kind === "loop-back") {
    const raw =
      cleanLabel ||
      (isVi
        ? `Lặp ×${edge.loopIterations ?? 2}`
        : `Loop ×${edge.loopIterations ?? 2}`);
    return truncateText(raw, MAX_PILL_CHARS);
  }

  // 2. State Effect / Protection edge (e.g. Repay -> Borrow reducing debt / lowering LTV)
  if (edge.kind === "repay-target") {
    const act = cleanLabel || (isVi ? "Hạ LTV" : "Lower LTV");
    if (hasUsd) {
      return truncateText(`${act} · -${formatCompactUsd(edge.amountUsd!)}`, MAX_PILL_CHARS);
    }
    return truncateText(act, MAX_PILL_CHARS);
  }

  // 3. Conditional trigger flow: preserve BOTH condition AND action/scale
  if (edge.kind === "conditional") {
    const cond = edge.conditionLabel?.trim() || "";
    const act = cleanLabel;
    const amt = hasUsd ? formatCompactUsd(edge.amountUsd!) : "";
    if (cond && act) {
      if (cond.toLowerCase().includes(act.toLowerCase())) {
        return truncateText(amt ? `${cond} · ${amt}` : cond, MAX_PILL_CHARS);
      }
      const withAmt = amt ? `${cond} · ${act} ${amt}` : `${cond} · ${act}`;
      if (withAmt.length <= MAX_PILL_CHARS) return withAmt;
      // Preserve intact multi-word Vietnamese/English action verbs (e.g. "Trả nợ", "Bắt đáy", "Buy Dip")
      // by dropping only a trailing asset symbol word before falling back to truncation.
      const words = act.split(/\s+/).filter(Boolean);
      const compactAct =
        words.length >= 2 && words[words.length - 1].length <= 8
          ? words.slice(0, -1).join(" ")
          : act;
      const compact = amt ? `${cond} · ${compactAct} ${amt}` : `${cond} · ${compactAct}`;
      return truncateText(compact, MAX_PILL_CHARS);
    }
    if (cond) {
      return truncateText(amt ? `${cond} · ${amt}` : cond, MAX_PILL_CHARS);
    }
    if (act) {
      return truncateText(amt ? `${act} · ${amt}` : act, MAX_PILL_CHARS);
    }
    return isVi ? "Điều kiện" : "Condition";
  }

  // 4. Value Flow (`split` / `merge` / `handoff`): ALWAYS preserve asset token symbol
  const asset = cleanLabel && !cleanLabel.endsWith("%") ? cleanLabel : "";

  if (edge.kind === "split" || edge.kind === "merge") {
    if (hasPct && hasUsd && asset) {
      return truncateText(
        `${formatSharePct(edge.sharePct!)} · ${formatCompactUsd(edge.amountUsd!)} ${asset}`,
        MAX_PILL_CHARS
      );
    }
    if (hasPct && asset) {
      return truncateText(`${formatSharePct(edge.sharePct!)} ${asset}`, MAX_PILL_CHARS);
    }
    if (hasUsd && asset) {
      return truncateText(`${formatCompactUsd(edge.amountUsd!)} ${asset}`, MAX_PILL_CHARS);
    }
    if (hasPct && hasUsd) {
      return truncateText(
        `${formatSharePct(edge.sharePct!)} · ${formatCompactUsd(edge.amountUsd!)}`,
        MAX_PILL_CHARS
      );
    }
    if (hasPct) {
      return truncateText(formatSharePct(edge.sharePct!), MAX_PILL_CHARS);
    }
    if (hasUsd) {
      return formatCompactUsd(edge.amountUsd!);
    }
    if (asset) {
      return truncateText(asset, MAX_PILL_CHARS);
    }
    return null;
  }

  // handoff: show both USD value & asset symbol when available
  if (hasUsd && asset) {
    return truncateText(`${formatCompactUsd(edge.amountUsd!)} ${asset}`, MAX_PILL_CHARS);
  }
  if (asset) {
    return truncateText(asset, MAX_PILL_CHARS);
  }
  if (hasUsd) {
    return formatCompactUsd(edge.amountUsd!);
  }
  return null;
}

function isStopLossConditional(edge: ExecutionGraphEdge): boolean {
  if (edge.kind !== "conditional") return false;
  const text = `${edge.conditionLabel ?? ""} ${edge.label ?? ""}`;
  return /(?:cắt\s*lỗ|\bSL\b|stop[\s-]*loss)/i.test(text);
}

function dedupePoints(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.75) {
      out.push({ x: pt.x, y: pt.y });
    }
  }
  return out;
}

function trimEndpointForArrow(points: Point[], pullbackPx = 1.6): Point[] {
  if (points.length < 2) return points;
  const next = points.map((p) => ({ ...p }));
  const last = next[next.length - 1];
  const prev = next[next.length - 2];
  const dx = last.x - prev.x;
  const dy = last.y - prev.y;
  const len = Math.hypot(dx, dy);
  if (len > pullbackPx + 2) {
    last.x -= (dx / len) * pullbackPx;
    last.y -= (dy / len) * pullbackPx;
  }
  return next;
}

function sampleCubic(p0: Point, c1: Point, c2: Point, p3: Point, steps = 16): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0.x +
      3 * mt * mt * t * c1.x +
      3 * mt * t * t * c2.x +
      t * t * t * p3.x;
    const y =
      mt * mt * mt * p0.y +
      3 * mt * mt * t * c1.y +
      3 * mt * t * t * c2.y +
      t * t * t * p3.y;
    pts.push({ x, y });
  }
  return pts;
}

function sampleQuadratic(p0: Point, c: Point, p2: Point, steps = 10): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * p0.x + 2 * mt * t * c.x + t * t * p2.x;
    const y = mt * mt * p0.y + 2 * mt * t * c.y + t * t * p2.y;
    pts.push({ x, y });
  }
  return pts;
}

function polylineArcMidpoint(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < pts.length; i += 1) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    segLens.push(len);
    total += len;
  }
  if (total < 1e-3) {
    return {
      x: (pts[0].x + pts[pts.length - 1].x) / 2,
      y: (pts[0].y + pts[pts.length - 1].y) / 2,
    };
  }
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const segLen = segLens[i];
    if (acc + segLen >= half) {
      const ratio = segLen > 0 ? (half - acc) / segLen : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * ratio,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * ratio,
      };
    }
    acc += segLen;
  }
  return pts[Math.floor(pts.length / 2)];
}

function buildDagEdgeSpline(
  rawPoints: Point[],
  rankdir: "LR" | "TB"
): { path: string; samplePoints: Point[]; midpoint: Point } {
  const points = trimEndpointForArrow(dedupePoints(rawPoints));
  if (points.length < 2) {
    return { path: "", samplePoints: [], midpoint: { x: 0, y: 0 } };
  }

  if (points.length === 2) {
    const [p0, p1] = points;
    if (rankdir === "LR" && Math.abs(p1.y - p0.y) > 2) {
      const midX = (p0.x + p1.x) / 2;
      const c1 = { x: midX, y: p0.y };
      const c2 = { x: midX, y: p1.y };
      const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
      const samplePoints = sampleCubic(p0, c1, c2, p1, 16);
      return { path, samplePoints, midpoint: polylineArcMidpoint(samplePoints) };
    }
    if (rankdir === "TB" && Math.abs(p1.x - p0.x) > 2) {
      const midY = (p0.y + p1.y) / 2;
      const c1 = { x: p0.x, y: midY };
      const c2 = { x: p1.x, y: midY };
      const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
      const samplePoints = sampleCubic(p0, c1, c2, p1, 16);
      return { path, samplePoints, midpoint: polylineArcMidpoint(samplePoints) };
    }
    const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    const samplePoints = [p0, p1];
    return { path, samplePoints, midpoint: polylineArcMidpoint(samplePoints) };
  }

  if (points.length === 3) {
    const [p0, p1, p2] = points;
    const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    const samplePoints = sampleQuadratic(p0, p1, p2, 14);
    return { path, samplePoints, midpoint: polylineArcMidpoint(samplePoints) };
  }

  // Smooth C1 midpoint quadratic spline across >= 4 Dagre waypoints
  const parts: string[] = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];
  const samplePoints: Point[] = [];
  let cursor = points[0];

  for (let i = 1; i < points.length - 1; i += 1) {
    const ctrl = points[i];
    const isLastCtrl = i === points.length - 2;
    const end: Point = isLastCtrl
      ? points[points.length - 1]
      : {
          x: (ctrl.x + points[i + 1].x) / 2,
          y: (ctrl.y + points[i + 1].y) / 2,
        };
    parts.push(
      `Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`
    );
    const segSamples = sampleQuadratic(cursor, ctrl, end, 8);
    if (samplePoints.length > 0) segSamples.shift();
    samplePoints.push(...segSamples);
    cursor = end;
  }

  return {
    path: parts.join(" "),
    samplePoints,
    midpoint: polylineArcMidpoint(samplePoints),
  };
}

function buildLoopBackOuterArc(
  src: PositionedNode,
  tgt: PositionedNode,
  rankdir: "LR" | "TB",
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  allNodes: PositionedNode[],
  loopIdx: number
): { path: string; samplePoints: Point[]; apex: Point } {
  const isSelfLoop = src.node.id === tgt.node.id;

  if (rankdir === "LR") {
    const channelY = bounds.maxY + 34 + loopIdx * 28;
    const hasNodeBelow = (ref: PositionedNode) =>
      allNodes.some(
        (other) =>
          other.node.id !== ref.node.id &&
          other.y >= ref.y + ref.height - 2 &&
          other.x < ref.x + ref.width - 4 &&
          other.x + other.width > ref.x + 4
      );

    const srcBlockedBelow = !isSelfLoop && hasNodeBelow(src);
    const tgtBlockedBelow = !isSelfLoop && hasNodeBelow(tgt);

    if (srcBlockedBelow || tgtBlockedBelow) {
      // Route cleanly outside the right/left flanks when nodes sit below endpoints
      const startPt: Point = srcBlockedBelow
        ? { x: src.x + src.width, y: src.cy }
        : { x: src.cx, y: src.y + src.height };
      const endPt: Point = tgtBlockedBelow
        ? { x: tgt.x - 1.6, y: tgt.cy }
        : { x: tgt.cx, y: tgt.y + tgt.height + 1.6 };
      const rightFlank = bounds.maxX + 26 + loopIdx * 16;
      const leftFlank = bounds.minX - 26 - loopIdx * 16;
      const waypoints: Point[] = [startPt];
      if (srcBlockedBelow) {
        waypoints.push({ x: rightFlank, y: startPt.y });
        waypoints.push({ x: rightFlank, y: channelY });
      } else {
        waypoints.push({ x: startPt.x, y: channelY });
      }
      if (tgtBlockedBelow) {
        waypoints.push({ x: leftFlank, y: channelY });
        waypoints.push({ x: leftFlank, y: endPt.y });
      } else {
        waypoints.push({ x: endPt.x, y: channelY });
      }
      waypoints.push(endPt);
      const built = buildDagEdgeSpline(waypoints, "LR");
      return {
        path: built.path,
        samplePoints: built.samplePoints,
        apex: { x: (src.cx + tgt.cx) / 2, y: channelY },
      };
    }

    const startPt: Point = {
      x: isSelfLoop ? src.cx + 22 : src.cx,
      y: src.y + src.height,
    };
    const endPt: Point = {
      x: isSelfLoop ? tgt.cx - 22 : tgt.cx,
      y: tgt.y + tgt.height + 1.6,
    };
    // Solve cubic control Y so B(0.5) lands cleanly at channelY below every node
    const ctrlY = (channelY - 0.125 * (startPt.y + endPt.y)) / 0.75;
    const c1: Point = { x: startPt.x, y: ctrlY };
    const c2: Point = { x: endPt.x, y: ctrlY };
    const path = `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`;
    const samplePoints = sampleCubic(startPt, c1, c2, endPt, 20);
    return {
      path,
      samplePoints,
      apex: { x: (startPt.x + endPt.x) / 2, y: channelY },
    };
  }

  // TB mode: route smooth outer-perimeter cubic Bezier arc to the RIGHT of the bounding box
  const channelX = bounds.maxX + 42 + loopIdx * 34;
  const startPt: Point = {
    x: src.x + src.width,
    y: isSelfLoop ? src.cy + 14 : src.cy,
  };
  const endPt: Point = {
    x: tgt.x + tgt.width + 1.6,
    y: isSelfLoop ? tgt.cy - 14 : tgt.cy,
  };
  const ctrlX = (channelX - 0.125 * (startPt.x + endPt.x)) / 0.75;
  const c1: Point = { x: ctrlX, y: startPt.y };
  const c2: Point = { x: ctrlX, y: endPt.y };
  const path = `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`;
  const samplePoints = sampleCubic(startPt, c1, c2, endPt, 20);
  return {
    path,
    samplePoints,
    apex: { x: channelX, y: (startPt.y + endPt.y) / 2 },
  };
}

function pointsHitOtherNode(
  samplePoints: Point[],
  srcId: string,
  tgtId: string,
  allNodes: PositionedNode[],
  pad = 10
): boolean {
  for (let i = 1; i < samplePoints.length - 1; i += 1) {
    const pt = samplePoints[i];
    for (const n of allNodes) {
      if (n.node.id === srcId || n.node.id === tgtId) continue;
      if (
        pt.x >= n.x - pad &&
        pt.x <= n.x + n.width + pad &&
        pt.y >= n.y - pad &&
        pt.y <= n.y + n.height + pad
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Routes non-layout state-effect / protection arcs (e.g. `Repay -> Borrow`) cleanly
 * without pulling or distorting the Dagre value-flow hierarchy.
 * Uses a graceful direct curved arc when clear of intermediate nodes, falling back to
 * an obstacle-free outer-perimeter channel above/beside the graph.
 */
function buildStateEffectArc(
  src: PositionedNode,
  tgt: PositionedNode,
  rankdir: "LR" | "TB",
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  allNodes: PositionedNode[],
  effectIdx: number
): { path: string; samplePoints: Point[]; apex: Point } {
  const dy = tgt.cy - src.cy;
  const dx = tgt.cx - src.cx;

  // Candidate 1: direct gently-bowed quadratic arc between facing edges
  let p0: Point;
  let p2: Point;
  let ctrl: Point;
  const isSideBySide = Math.abs(dy) < 30 && Math.abs(dx) > src.width * 0.85;
  if (isSideBySide) {
    p0 = dx > 0 ? { x: src.x + src.width, y: src.cy } : { x: src.x, y: src.cy };
    p2 = dx > 0 ? { x: tgt.x - 1.6, y: tgt.cy } : { x: tgt.x + tgt.width + 1.6, y: tgt.cy };
    ctrl = { x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2 - 18 - effectIdx * 14 };
  } else if (Math.abs(dy) >= 24) {
    p0 = dy > 0 ? { x: src.cx, y: src.y + src.height } : { x: src.cx, y: src.y };
    p2 = dy > 0 ? { x: tgt.cx, y: tgt.y - 1.6 } : { x: tgt.cx, y: tgt.y + tgt.height + 1.6 };
    const bow = dx <= 0 ? 28 : -28;
    ctrl = { x: (p0.x + p2.x) / 2 + bow, y: (p0.y + p2.y) / 2 };
  } else {
    p0 = { x: src.cx, y: src.y };
    p2 = { x: tgt.cx, y: tgt.y - 1.6 };
    ctrl = { x: (p0.x + p2.x) / 2, y: Math.min(p0.y, p2.y) - 34 - effectIdx * 22 };
  }
  const directSamples = sampleQuadratic(p0, ctrl, p2, 16);
  if (!pointsHitOtherNode(directSamples, src.node.id, tgt.node.id, allNodes, 8)) {
    const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    return {
      path,
      samplePoints: directSamples,
      apex: polylineArcMidpoint(directSamples),
    };
  }

  // Fallback: obstacle-free outer-perimeter channel (top in LR, left in TB — opposite to loop-back!)
  // Route around outer flanks whenever intermediate nodes sit above (LR) or left of (TB) either endpoint.
  if (rankdir === "LR") {
    const channelY = bounds.minY - 30 - effectIdx * 28;
    const hasNodeAbove = (ref: PositionedNode) =>
      allNodes.some(
        (other) =>
          other.node.id !== ref.node.id &&
          other.y + other.height <= ref.y + 2 &&
          other.x < ref.x + ref.width - 4 &&
          other.x + other.width > ref.x + 4
      );
    const srcBlockedAbove = hasNodeAbove(src);
    const tgtBlockedAbove = hasNodeAbove(tgt);
    if (srcBlockedAbove || tgtBlockedAbove) {
      const srcGoRight = src.cx >= tgt.cx;
      const startPt: Point = srcBlockedAbove
        ? srcGoRight
          ? { x: src.x + src.width, y: src.cy }
          : { x: src.x, y: src.cy }
        : { x: src.cx, y: src.y };
      const endPt: Point = tgtBlockedAbove
        ? srcGoRight
          ? { x: tgt.x - 1.6, y: tgt.cy }
          : { x: tgt.x + tgt.width + 1.6, y: tgt.cy }
        : { x: tgt.cx, y: tgt.y - 1.6 };
      const rightFlank = bounds.maxX + 26 + effectIdx * 18;
      const leftFlank = bounds.minX - 26 - effectIdx * 18;
      const waypoints: Point[] = [startPt];
      if (srcBlockedAbove) {
        const sx = srcGoRight ? rightFlank : leftFlank;
        waypoints.push({ x: sx, y: startPt.y }, { x: sx, y: channelY });
      } else {
        waypoints.push({ x: startPt.x, y: channelY });
      }
      if (tgtBlockedAbove) {
        const tx = srcGoRight ? leftFlank : rightFlank;
        waypoints.push({ x: tx, y: channelY }, { x: tx, y: endPt.y });
      } else {
        waypoints.push({ x: endPt.x, y: channelY });
      }
      waypoints.push(endPt);
      const built = buildDagEdgeSpline(waypoints, "LR");
      return {
        path: built.path,
        samplePoints: built.samplePoints,
        apex: { x: (src.cx + tgt.cx) / 2, y: channelY },
      };
    }
    const startPt: Point = { x: src.cx, y: src.y };
    const endPt: Point = { x: tgt.cx, y: tgt.y - 1.6 };
    const ctrlY = (channelY - 0.125 * (startPt.y + endPt.y)) / 0.75;
    const c1: Point = { x: startPt.x, y: ctrlY };
    const c2: Point = { x: endPt.x, y: ctrlY };
    const path = `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`;
    const samplePoints = sampleCubic(startPt, c1, c2, endPt, 20);
    return {
      path,
      samplePoints,
      apex: { x: (startPt.x + endPt.x) / 2, y: channelY },
    };
  }

  const channelX = bounds.minX - 42 - effectIdx * 34;
  const hasNodeLeft = (ref: PositionedNode) =>
    allNodes.some(
      (other) =>
        other.node.id !== ref.node.id &&
        other.x + other.width <= ref.x + 2 &&
        other.y < ref.y + ref.height - 4 &&
        other.y + other.height > ref.y + 4
    );
  const srcBlockedLeft = hasNodeLeft(src);
  const tgtBlockedLeft = hasNodeLeft(tgt);
  if (srcBlockedLeft || tgtBlockedLeft) {
    const startPt: Point = srcBlockedLeft
      ? { x: src.cx, y: src.y + src.height }
      : { x: src.x, y: src.cy };
    const endPt: Point = tgtBlockedLeft
      ? { x: tgt.cx, y: tgt.y - 1.6 }
      : { x: tgt.x - 1.6, y: tgt.cy };
    const bottomFlank = bounds.maxY + 26 + effectIdx * 18;
    const topFlank = bounds.minY - 26 - effectIdx * 18;
    const waypoints: Point[] = [startPt];
    if (srcBlockedLeft) {
      waypoints.push({ x: startPt.x, y: bottomFlank }, { x: channelX, y: bottomFlank });
    } else {
      waypoints.push({ x: channelX, y: startPt.y });
    }
    if (tgtBlockedLeft) {
      waypoints.push({ x: channelX, y: topFlank }, { x: endPt.x, y: topFlank });
    } else {
      waypoints.push({ x: channelX, y: endPt.y });
    }
    waypoints.push(endPt);
    const built = buildDagEdgeSpline(waypoints, "TB");
    return {
      path: built.path,
      samplePoints: built.samplePoints,
      apex: { x: channelX, y: (src.cy + tgt.cy) / 2 },
    };
  }
  const startPt: Point = { x: src.x, y: src.cy };
  const endPt: Point = { x: tgt.x - 1.6, y: tgt.cy };
  const ctrlX = (channelX - 0.125 * (startPt.x + endPt.x)) / 0.75;
  const c1: Point = { x: ctrlX, y: startPt.y };
  const c2: Point = { x: ctrlX, y: endPt.y };
  const path = `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`;
  const samplePoints = sampleCubic(startPt, c1, c2, endPt, 20);
  return {
    path,
    samplePoints,
    apex: { x: channelX, y: (startPt.y + endPt.y) / 2 },
  };
}

function repelEdgePills(
  pills: EdgePillLayout[],
  nodes: PositionedNode[],
  rankdir: "LR" | "TB"
): void {
  const pillMargin = 6;
  const nodeMargin = 8;

  for (let pass = 0; pass < 5; pass += 1) {
    // Pairwise pill-vs-pill separation
    for (let i = 0; i < pills.length; i += 1) {
      for (let j = i + 1; j < pills.length; j += 1) {
        const a = pills[i];
        const b = pills[j];
        const overlapX = (a.width + b.width) / 2 + pillMargin - Math.abs(a.x - b.x);
        const overlapY = (a.height + b.height) / 2 + pillMargin - Math.abs(a.y - b.y);
        if (overlapX > 0 && overlapY > 0) {
          if (rankdir === "LR" || overlapY <= overlapX) {
            const dir = a.y <= b.y ? -1 : 1;
            const shift = Math.max(14, Math.ceil(overlapY / 2) + 2);
            a.y += dir * shift;
            b.y -= dir * shift;
          } else {
            const dir = a.x <= b.x ? -1 : 1;
            const shift = Math.max(14, Math.ceil(overlapX / 2) + 2);
            a.x += dir * shift;
            b.x -= dir * shift;
          }
        }
      }
    }

    // Pill-vs-node clearance
    for (const pill of pills) {
      for (const node of nodes) {
        const overlapX = (pill.width + node.width) / 2 + nodeMargin - Math.abs(pill.x - node.cx);
        const overlapY = (pill.height + node.height) / 2 + nodeMargin - Math.abs(pill.y - node.cy);
        if (overlapX > 0 && overlapY > 0) {
          if (overlapY <= overlapX) {
            const dir = pill.y < node.cy ? -1 : 1;
            pill.y += dir * Math.max(12, Math.ceil(overlapY) + 2);
          } else {
            const dir = pill.x < node.cx ? -1 : 1;
            pill.x += dir * Math.max(12, Math.ceil(overlapX) + 2);
          }
        }
      }
    }
  }
}

function computeDagreLayout(
  graph: ExecutionFlowGraph,
  rankdir: "LR" | "TB",
  isVi: boolean
): DagreLayoutResult {
  const nodeById = new Map<string, ExecutionGraphNode>();
  const dimsById = new Map<string, { width: number; height: number }>();

  for (const node of graph.nodes) {
    const dims =
      node.kind === "wallet-root"
        ? { width: WALLET_NODE_WIDTH, height: WALLET_NODE_HEIGHT }
        : { width: STEP_NODE_WIDTH, height: STEP_NODE_HEIGHT };
    nodeById.set(node.id, node);
    dimsById.set(node.id, dims);
  }

  const dagEdges: ExecutionGraphEdge[] = [];
  const loopBackEdges: ExecutionGraphEdge[] = [];
  const stateEffectEdges: ExecutionGraphEdge[] = [];

  for (const edge of graph.edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    if (edge.kind === "repay-target") {
      stateEffectEdges.push(edge);
      continue;
    }
    if (edge.kind === "loop-back" || edge.from === edge.to) {
      loopBackEdges.push(edge);
      continue;
    }
    // Guarantee acyclic input to Dagre by trusting wallet_root edges & cycle-broken dagParentsByStepId
    const isSafeDagEdge =
      edge.from === WALLET_ROOT_NODE_ID ||
      (graph.dagParentsByStepId[edge.to]?.includes(edge.from) ?? false);
    if (!isSafeDagEdge) {
      loopBackEdges.push(edge);
      continue;
    }
    dagEdges.push(edge);
  }

  // Ensure LR ranksep breathes slightly if a DAG edge carries a wider pill (e.g. "50% · $10K USDC")
  let maxDagPillW = 0;
  const dagPillMeta = new Map<string, { text: string; width: number }>();
  for (const edge of dagEdges) {
    const pillText = formatEdgePillText(edge, isVi);
    if (pillText) {
      const width = estimatePillWidth(pillText, edge.kind, 36);
      dagPillMeta.set(edge.id, { text: pillText, width });
      if (width > maxDagPillW) maxDagPillW = width;
    }
  }

  const lrRanksep = Math.max(114, Math.min(176, maxDagPillW + 28));

  const g = new graphlib.Graph({ multigraph: true });
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir,
    ranksep: rankdir === "LR" ? lrRanksep : 76,
    nodesep: rankdir === "LR" ? 36 : 32,
    edgesep: rankdir === "LR" ? 24 : 20,
    marginx: 22,
    marginy: 22,
  });

  for (const node of graph.nodes) {
    const dims = dimsById.get(node.id) ?? {
      width: STEP_NODE_WIDTH,
      height: STEP_NODE_HEIGHT,
    };
    g.setNode(node.id, dims);
  }

  for (const edge of dagEdges) {
    g.setEdge(edge.from, edge.to, {}, edge.id);
  }

  dagreLayout(g);

  const positionedNodes: PositionedNode[] = graph.nodes.map((node, idx) => {
    const pos = g.node(node.id) as { x?: number; y?: number } | undefined;
    const dims = dimsById.get(node.id) ?? {
      width: STEP_NODE_WIDTH,
      height: STEP_NODE_HEIGHT,
    };
    const cx =
      pos && Number.isFinite(pos.x)
        ? (pos.x as number)
        : idx * (STEP_NODE_WIDTH + 88) + dims.width / 2;
    const cy =
      pos && Number.isFinite(pos.y) ? (pos.y as number) : dims.height / 2 + 20;
    return {
      node,
      x: cx - dims.width / 2,
      y: cy - dims.height / 2,
      cx,
      cy,
      width: dims.width,
      height: dims.height,
    };
  });

  const positionedById = new Map(positionedNodes.map((n) => [n.node.id, n]));

  let nodeMinX = Infinity;
  let nodeMaxX = -Infinity;
  let nodeMinY = Infinity;
  let nodeMaxY = -Infinity;
  for (const n of positionedNodes) {
    nodeMinX = Math.min(nodeMinX, n.x);
    nodeMaxX = Math.max(nodeMaxX, n.x + n.width);
    nodeMinY = Math.min(nodeMinY, n.y);
    nodeMaxY = Math.max(nodeMaxY, n.y + n.height);
  }

  const routedEdges: RoutedEdge[] = [];
  const pillsToRepel: EdgePillLayout[] = [];

  // 1. Route DAG edges via Dagre waypoints
  for (const edge of dagEdges) {
    const src = positionedById.get(edge.from);
    const tgt = positionedById.get(edge.to);
    if (!src || !tgt) continue;
    const dagreEdge = g.edge(edge.from, edge.to, edge.id) as
      | { points?: Point[] }
      | undefined;
    const rawPoints: Point[] =
      dagreEdge?.points && dagreEdge.points.length >= 2
        ? dagreEdge.points
        : [
            rankdir === "LR"
              ? { x: src.x + src.width, y: src.cy }
              : { x: src.cx, y: src.y + src.height },
            rankdir === "LR"
              ? { x: tgt.x, y: tgt.cy }
              : { x: tgt.cx, y: tgt.y },
          ];
    const built = buildDagEdgeSpline(rawPoints, rankdir);
    const pillMeta = dagPillMeta.get(edge.id);
    let pill: EdgePillLayout | null = null;
    if (pillMeta) {
      pill = {
        edgeId: edge.id,
        text: pillMeta.text,
        x: built.midpoint.x,
        y: built.midpoint.y,
        width: pillMeta.width,
        height: PILL_HEIGHT,
      };
      pillsToRepel.push(pill);
    }

    routedEdges.push({
      edge,
      path: built.path,
      isLoopArc: false,
      isStateEffect: false,
      isSlConditional: isStopLossConditional(edge),
      samplePoints: built.samplePoints,
      pill,
    });
  }

  // 2. Route loop-back edges cleanly around the outer perimeter
  loopBackEdges.forEach((edge, loopIdx) => {
    const src = positionedById.get(edge.from);
    const tgt = positionedById.get(edge.to);
    if (!src || !tgt) return;
    const arc = buildLoopBackOuterArc(
      src,
      tgt,
      rankdir,
      { minX: nodeMinX, maxX: nodeMaxX, minY: nodeMinY, maxY: nodeMaxY },
      positionedNodes,
      loopIdx
    );
    const pillText = formatEdgePillText(edge, isVi);
    let pill: EdgePillLayout | null = null;
    if (pillText) {
      pill = {
        edgeId: edge.id,
        text: pillText,
        x: arc.apex.x,
        y: arc.apex.y,
        width: estimatePillWidth(pillText, edge.kind, 42),
        height: PILL_HEIGHT,
      };
      pillsToRepel.push(pill);
    }

    routedEdges.push({
      edge,
      path: arc.path,
      isLoopArc: true,
      isStateEffect: false,
      isSlConditional: false,
      samplePoints: arc.samplePoints,
      pill,
    });
  });

  // 2b. Route non-layout state-effect / protection edges (`repay-target`: Repay -> Borrow)
  stateEffectEdges.forEach((edge, effectIdx) => {
    const src = positionedById.get(edge.from);
    const tgt = positionedById.get(edge.to);
    if (!src || !tgt) return;
    const arc = buildStateEffectArc(
      src,
      tgt,
      rankdir,
      { minX: nodeMinX, maxX: nodeMaxX, minY: nodeMinY, maxY: nodeMaxY },
      positionedNodes,
      effectIdx
    );
    const pillText = formatEdgePillText(edge, isVi);
    let pill: EdgePillLayout | null = null;
    if (pillText) {
      pill = {
        edgeId: edge.id,
        text: pillText,
        x: arc.apex.x,
        y: arc.apex.y,
        width: estimatePillWidth(pillText, edge.kind, 48),
        height: PILL_HEIGHT,
      };
      pillsToRepel.push(pill);
    }

    routedEdges.push({
      edge,
      path: arc.path,
      isLoopArc: false,
      isStateEffect: true,
      isSlConditional: false,
      samplePoints: arc.samplePoints,
      pill,
    });
  });

  // 3. 3-pass pairwise repulsion so no two edge pills or node cards ever overlap
  repelEdgePills(pillsToRepel, positionedNodes, rankdir);

  // 4. Compute 16px-padded SVG viewBox covering all nodes, curves, outer loop arcs, and pills
  let minX = nodeMinX;
  let maxX = nodeMaxX;
  let minY = nodeMinY;
  let maxY = nodeMaxY;

  for (const re of routedEdges) {
    for (const pt of re.samplePoints) {
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
    if (re.pill) {
      minX = Math.min(minX, re.pill.x - re.pill.width / 2);
      maxX = Math.max(maxX, re.pill.x + re.pill.width / 2);
      minY = Math.min(minY, re.pill.y - re.pill.height / 2);
      maxY = Math.max(maxY, re.pill.y + re.pill.height / 2);
    }
  }

  const pad = 16;
  const vbX = Math.floor(minX - pad);
  const vbY = Math.floor(minY - pad);
  const vbW = Math.max(220, Math.ceil(maxX - minX + pad * 2));
  const vbH = Math.max(96, Math.ceil(maxY - minY + pad * 2));

  return {
    rankdir,
    nodes: positionedNodes,
    edges: routedEdges,
    vbX,
    vbY,
    vbW,
    vbH,
  };
}

export function StrategyFlowGraph({
  graph,
  stepStatusById,
  hoveredStepId,
  focusedStepId,
  locale,
  expanded = false,
  pinned = false,
  onToggleExpanded,
  onHoverStep,
  onSelectStep,
  onHideGraph,
}: StrategyFlowGraphProps) {
  const isVi = locale === "vi";
  const rawUid = useId();
  const uid = useMemo(() => rawUid.replace(/[^a-zA-Z0-9_-]/g, ""), [rawUid]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(640);
  const hasNodes = graph.nodes.length > 0;

  useEffect(() => {
    const el = containerRef.current;
    if (!hasNodes || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect?.width;
      if (typeof nextWidth === "number" && Number.isFinite(nextWidth) && nextWidth > 0) {
        setContainerWidth((prev) => (Math.abs(prev - nextWidth) >= 8 ? nextWidth : prev));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNodes]);

  const targetH = expanded ? 390 : 256;

  const layout = useMemo<DagreLayoutResult | null>(() => {
    if (graph.nodes.length === 0) {
      return null;
    }

    if (containerWidth < 520) {
      return computeDagreLayout(graph, "TB", isVi);
    }

    const lrLayout = computeDagreLayout(graph, "LR", isVi);
    const tbLayout = computeDagreLayout(graph, "TB", isVi);

    const usableW = Math.max(260, containerWidth - 16);
    const scoreLayout = (cand: DagreLayoutResult, bias: number) => {
      const scale = Math.min(
        1.08,
        usableW / Math.max(cand.vbW, 1),
        targetH / Math.max(cand.vbH, 1)
      );
      return scale * bias;
    };

    return scoreLayout(lrLayout, 1.12) >= scoreLayout(tbLayout, 1.0)
      ? lrLayout
      : tbLayout;
  }, [graph, isVi, containerWidth, targetH]);

  if (!layout) {
    return null;
  }

  const activeStepId = hoveredStepId ?? focusedStepId;
  const topologyLabel = TOPOLOGY_LABELS[graph.topology]?.[locale] ?? TOPOLOGY_LABELS.linear[locale];
  const hasConditionalEdge = graph.edges.some((e) => e.kind === "conditional");
  const hasProtectEdge = graph.edges.some((e) => e.kind === "repay-target");
  const hasLoopEdge = graph.edges.some((e) => e.kind === "loop-back");

  // Fit SVG height cleanly to container aspect without empty letterboxing or clipping
  const maxBodyHeight = pinned
    ? expanded
      ? 340
      : 204
    : expanded
      ? 404
      : 256;
  const usableWidth = Math.max(260, containerWidth - 16);
  const scaleToFit = Math.min(1.08, usableWidth / Math.max(layout.vbW, 1));
  const computedSvgHeight = Math.min(
    maxBodyHeight,
    Math.max(114, Math.round(layout.vbH * scaleToFit))
  );

  const markerId = (tone: ArrowTone) => `sfg-arrow-${uid}-${tone}`;

  return (
    <div
      data-testid="strategy-flow-graph"
      data-topology={graph.topology}
      data-rankdir={layout.rankdir}
      className={`${pinned ? "" : "mb-3 "}overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0`}
    >
      {/* Compact 32px Obsidian Header Bar */}
      <div className="flex h-8 items-center justify-between gap-2 border-b border-border bg-surface-1 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[11px] font-medium text-zinc-200">
            {isVi ? "Sơ đồ dòng tiền" : "Cashflow Graph"}
          </span>
          <span
            data-testid="strategy-flow-topology-tag"
            className="inline-flex shrink-0 items-center rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400"
          >
            {topologyLabel}
          </span>
          {(hasConditionalEdge || hasProtectEdge || hasLoopEdge) && (
            <div
              data-testid="strategy-flow-edge-legend"
              className="hidden items-center gap-2.5 pl-1.5 text-[10px] text-zinc-400 @md:flex"
            >
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-0 w-3 border-t-[1.5px] border-zinc-400" aria-hidden="true" />
                <span>{isVi ? "Dòng tiền" : "Cashflow"}</span>
              </span>
              {hasConditionalEdge && (
                <span className="inline-flex items-center gap-1 text-amber-300/90">
                  <span className="inline-block h-0 w-3 border-t-[1.5px] border-dashed border-amber-400" aria-hidden="true" />
                  <span>{isVi ? "Điều kiện" : "Conditional"}</span>
                </span>
              )}
              {hasProtectEdge && (
                <span className="inline-flex items-center gap-1 text-teal-300/90">
                  <span className="inline-block h-0 w-3 border-t-[1.5px] border-dotted border-teal-400" aria-hidden="true" />
                  <span>{isVi ? "Hạ LTV" : "Protect LTV"}</span>
                </span>
              )}
              {hasLoopEdge && (
                <span className="inline-flex items-center gap-1 text-sky-300/90">
                  <span className="inline-block h-0 w-3 border-t-[1.5px] border-dashed border-sky-400" aria-hidden="true" />
                  <span>{isVi ? "Vòng lặp" : "Loop"}</span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onToggleExpanded && (
            <button
              type="button"
              data-testid="strategy-flow-expand-btn"
              onClick={onToggleExpanded}
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[3px] px-1.5 text-[10.5px] font-medium text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              {expanded ? (
                <>
                  <Minimize2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{isVi ? "Thu gọn" : "Compact"}</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{isVi ? "Phóng to" : "Expand"}</span>
                </>
              )}
            </button>
          )}
          {onHideGraph && (
            <button
              type="button"
              data-testid="strategy-flow-hide-btn"
              onClick={onHideGraph}
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[3px] px-1.5 text-[10.5px] font-medium text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <EyeOff className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{isVi ? "Ẩn sơ đồ" : "Hide graph"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Responsive 2D SVG Canvas */}
      <div
        ref={containerRef}
        className={`w-full overflow-hidden bg-surface-0 px-2 py-1.5 transition-[max-height] duration-200 ${
          pinned
            ? expanded
              ? "max-h-[44vh]"
              : "max-h-[28vh]"
            : expanded
              ? "max-h-[420px]"
              : "max-h-[268px]"
        }`}
      >
        <svg
          role="img"
          aria-label={
            isVi
              ? `Sơ đồ dòng tiền chiến lược (${topologyLabel})`
              : `Strategy cashflow graph (${topologyLabel})`
          }
          viewBox={`${layout.vbX} ${layout.vbY} ${layout.vbW} ${layout.vbH}`}
          preserveAspectRatio="xMidYMid meet"
          className="block w-full select-none"
          style={{ height: computedSvgHeight }}
        >
          <defs>
            {(Object.keys(ARROW_TONE_COLORS) as ArrowTone[]).map((tone) => (
              <marker
                key={tone}
                id={markerId(tone)}
                viewBox="0 0 6 6"
                refX="5.2"
                refY="3"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <path d="M 0.5 0.7 L 5.4 3 L 0.5 5.3 z" fill={ARROW_TONE_COLORS[tone]} />
              </marker>
            ))}
          </defs>

          {/* Layer 1: Smooth Directed Edges & Outer Loop Arcs */}
          <g>
            {layout.edges.map((routed) => {
              const { edge, path, isLoopArc, isStateEffect, isSlConditional } = routed;
              const isTouchingActive =
                activeStepId !== null &&
                (edge.from === activeStepId || edge.to === activeStepId);
              const isDimmed = activeStepId !== null && !isTouchingActive;
              const upstreamExecuted = stepStatusById[edge.from] === "executed";

              let stroke = ARROW_TONE_COLORS.neutral;
              let strokeWidth = 1.5;
              let dashArray: string | undefined;
              let tone: ArrowTone = "neutral";

              if (isStateEffect || edge.kind === "repay-target") {
                stroke = ARROW_TONE_COLORS.protect;
                strokeWidth = isTouchingActive ? 2.1 : 1.65;
                dashArray = "6 3 2 3";
                tone = "protect";
              } else if (isLoopArc || edge.kind === "loop-back") {
                stroke = ARROW_TONE_COLORS.accent;
                strokeWidth = isTouchingActive ? 2 : 1.5;
                dashArray = "5 3";
                tone = "accent";
              } else if (edge.kind === "conditional") {
                stroke = isSlConditional
                  ? ARROW_TONE_COLORS.coral
                  : ARROW_TONE_COLORS.amber;
                strokeWidth = isTouchingActive ? 2 : 1.5;
                dashArray = "4 3";
                tone = isSlConditional ? "coral" : "amber";
              } else if (edge.kind === "split" || edge.kind === "merge") {
                if (isTouchingActive) {
                  stroke = ARROW_TONE_COLORS.accent;
                  strokeWidth = 2;
                  tone = "accent";
                } else if (upstreamExecuted) {
                  stroke = ARROW_TONE_COLORS.up;
                  strokeWidth = 1.6;
                  tone = "up";
                } else {
                  stroke = ARROW_TONE_COLORS.split;
                  strokeWidth = 1.6;
                  tone = "split";
                }
              } else {
                // handoff
                if (isTouchingActive) {
                  stroke = ARROW_TONE_COLORS.hover;
                  strokeWidth = 2;
                  tone = "hover";
                } else if (upstreamExecuted) {
                  stroke = ARROW_TONE_COLORS.up;
                  strokeWidth = 1.6;
                  tone = "up";
                } else {
                  stroke = ARROW_TONE_COLORS.neutral;
                  strokeWidth = 1.5;
                  tone = "neutral";
                }
              }

              return (
                <path
                  key={edge.id}
                  data-testid={`graph-edge-${edge.id}`}
                  data-edge-kind={edge.kind}
                  d={path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dashArray}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  markerEnd={`url(#${markerId(tone)})`}
                  opacity={isDimmed ? 0.35 : 1}
                  style={{ transition: "opacity 150ms ease, stroke 150ms ease" }}
                />
              );
            })}
          </g>

          {/* Layer 2: Opaque Zero-Overlap Edge Label Pills */}
          <g>
            {layout.edges.map((routed) => {
              const { edge, pill, isLoopArc, isStateEffect, isSlConditional } = routed;
              if (!pill) return null;
              const isTouchingActive =
                activeStepId !== null &&
                (edge.from === activeStepId || edge.to === activeStepId);
              const isDimmed = activeStepId !== null && !isTouchingActive;
              const upstreamExecuted = stepStatusById[edge.from] === "executed";

              let borderStroke = "#3b404c";
              let textColor = "#cfd2d8";

              if (isStateEffect || edge.kind === "repay-target") {
                borderStroke = isTouchingActive ? "#4fb8a6" : "rgba(79, 184, 166, 0.65)";
                textColor = "#6fd4c3";
              } else if (isLoopArc || edge.kind === "loop-back") {
                borderStroke = isTouchingActive ? "#7aa7e8" : "rgba(122, 167, 232, 0.55)";
                textColor = "#93bdf2";
              } else if (edge.kind === "conditional") {
                borderStroke = isSlConditional
                  ? "rgba(222, 106, 79, 0.6)"
                  : "rgba(217, 155, 67, 0.6)";
                textColor = isSlConditional ? "#eb856d" : "#e6b05c";
              } else if (isTouchingActive) {
                borderStroke =
                  edge.kind === "split" || edge.kind === "merge"
                    ? "rgba(122, 167, 232, 0.75)"
                    : "#6b7280";
                textColor = "#e2e5eb";
              } else if (upstreamExecuted) {
                borderStroke = "rgba(137, 194, 110, 0.55)";
                textColor = "#9ed185";
              }

              return (
                <g
                  key={`pill-${edge.id}`}
                  data-testid={`graph-edge-pill-${edge.id}`}
                  opacity={isDimmed ? 0.35 : 1}
                  style={{
                    pointerEvents: "none",
                    transition: "opacity 150ms ease",
                  }}
                >
                  <rect
                    x={pill.x - pill.width / 2}
                    y={pill.y - pill.height / 2}
                    width={pill.width}
                    height={pill.height}
                    rx={7}
                    fill="#1c1f26"
                    stroke={borderStroke}
                    strokeWidth={1}
                  />
                  <text
                    x={pill.x}
                    y={pill.y + 3.6}
                    textAnchor="middle"
                    fill={textColor}
                    fontSize={10.5}
                    fontWeight={500}
                    style={{
                      fontFamily:
                        edge.kind === "conditional" ||
                        edge.kind === "loop-back" ||
                        edge.kind === "repay-target"
                          ? "var(--font-sans)"
                          : "var(--font-mono)",
                    }}
                  >
                    {pill.text}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Layer 3: Obsidian Node Cards */}
          <g>
            {layout.nodes.map((positioned) => {
              const { node, x, y, width, height } = positioned;

              if (node.kind === "wallet-root") {
                const isConnectedToActive =
                  activeStepId !== null &&
                  graph.edges.some(
                    (e) => e.from === node.id && e.to === activeStepId
                  );
                const walletDimmed = activeStepId !== null && !isConnectedToActive;
                const walletAmt = formatNodeMetric(node);

                return (
                  <g
                    key={node.id}
                    data-testid="graph-node-wallet_root"
                    transform={`translate(${x}, ${y})`}
                    opacity={walletDimmed ? 0.65 : 1}
                    style={{ transition: "opacity 150ms ease" }}
                  >
                    <title>
                      {`${node.title} · ${walletAmt}`}
                    </title>
                    <rect
                      x={0}
                      y={0}
                      width={width}
                      height={height}
                      rx={6}
                      fill="#1c1e24"
                      stroke={isConnectedToActive ? "#7aa7e8" : "#3b404c"}
                      strokeWidth={isConnectedToActive ? 1.4 : 1.15}
                      strokeDasharray="3.5 2.5"
                    />
                    {/* Minimal inline wallet glyph */}
                    <g transform="translate(10, 11)" stroke="#9a9fa8" fill="none" strokeWidth={1.3}>
                      <rect x={0.5} y={1.5} width={11} height={8.5} rx={1.6} />
                      <path d="M 8 5.75 H 11.5" strokeLinecap="round" />
                      <path d="M 2 1.5 L 9.5 0.3" strokeLinecap="round" opacity={0.7} />
                    </g>
                    <text
                      x={26}
                      y={20}
                      fill="#cfd2d8"
                      fontSize={11}
                      fontWeight={600}
                      style={{ fontFamily: "var(--font-sans)" }}
                    >
                      {isVi ? "Ví" : "Wallet"}
                    </text>
                    <text
                      x={10}
                      y={39.5}
                      fill="#c8ccd4"
                      fontSize={11.5}
                      fontWeight={600}
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {walletAmt}
                    </text>
                  </g>
                );
              }

              const status: GraphNodeRunStatus = stepStatusById[node.id] ?? "idle";
              const isHighlighted =
                hoveredStepId === node.id || focusedStepId === node.id;
              const isAdjacentToActive =
                activeStepId !== null &&
                (activeStepId === node.id ||
                  graph.edges.some(
                    (e) =>
                      (e.from === activeStepId && e.to === node.id) ||
                      (e.to === activeStepId && e.from === node.id)
                  ));
              const isDimmedNode = activeStepId !== null && !isAdjacentToActive;

              const protocolLabel = resolveNodeProtocolBadge(node, isVi);
              const stepNumStr =
                status === "executed"
                  ? "✓"
                  : node.stepIndex !== undefined
                    ? `#${node.stepIndex}`
                    : "•";
              const stepPillWidth = stepNumStr.length >= 3 ? 23 : 19;

              const metricText = formatNodeMetric(node);
              const hasLoopTag = (node.loopIterations ?? 1) > 1;
              const loopTagText = hasLoopTag ? `×${node.loopIterations}` : "";
              const loopTagWidth = hasLoopTag
                ? Math.max(20, Math.ceil(estimateMonoPx(loopTagText, 9) + 8))
                : 0;

              // Top row non-overlapping horizontal budget:
              // Left: #stepIndex (x=10) + protocolLabel + optional ×N loop badge
              // Right: live metric (right-aligned at x=width-20) + 6px status dot (cx=width-11)
              const protocolStartX = 10 + stepPillWidth + 5;
              const estMetricPx = Math.ceil(estimateMonoPx(metricText, 11) + 2);
              const metricLeftX = width - 20 - estMetricPx;
              const availProtocolPx =
                metricLeftX - 6 - protocolStartX - (hasLoopTag ? loopTagWidth + 5 : 0);
              const displayProtocol =
                protocolLabel && availProtocolPx >= 18
                  ? truncateToWidth(protocolLabel, availProtocolPx, 10)
                  : "";
              const protocolWidthPx = displayProtocol
                ? Math.ceil(estimateSansPx(displayProtocol, 10))
                : 0;
              const loopTagX = Math.min(
                metricLeftX - 6 - loopTagWidth,
                displayProtocol ? protocolStartX + protocolWidthPx + 5 : protocolStartX
              );

              // Bottom row: full dedicated 176px width (x=10..186) exclusively for crisp action title
              const rawTitleBase =
                cleanProtocolSuffix(node.title) || node.shortTitle || node.title;
              const shortTitle = truncateTitleWordAware(rawTitleBase, width - 20, 11.5, 25);

              // Border & status dot tone (strictly restrained Obsidian palette)
              let cardStroke = "#2c303a";
              let cardStrokeWidth = 1.1;
              let cardFill = "#181a1e";
              if (isHighlighted) {
                cardStroke = "#7aa7e8";
                cardStrokeWidth = 1.75;
                cardFill = "#1c1f26";
              } else if (status === "executed") {
                cardStroke = "rgba(137, 194, 110, 0.5)";
                cardStrokeWidth = 1.25;
              } else if (status === "error" || status === "blocked") {
                cardStroke = "rgba(222, 106, 79, 0.65)";
                cardStrokeWidth = 1.25;
              } else if (status === "running" || status === "pending") {
                cardStroke = "rgba(217, 155, 67, 0.65)";
                cardStrokeWidth = 1.25;
              }

              const statusDotColor =
                status === "executed"
                  ? "#89c26e"
                  : status === "error" || status === "blocked"
                    ? "#de6a4f"
                    : status === "running" || status === "pending"
                      ? "#d99b43"
                      : status === "ready"
                        ? "#cfd2d8"
                        : "#4d525f";

              const stepPillTextColor =
                status === "executed"
                  ? "#89c26e"
                  : isHighlighted
                    ? "#cfd2d8"
                    : "#9a9fa8";

              const selectable = node.stepIndex !== undefined;
              const accessibleName = `${
                selectable
                  ? isVi
                    ? `Bước ${node.stepIndex}`
                    : `Step ${node.stepIndex}`
                  : isVi ? "Kịch bản" : "Scenario"
              } ${node.title}${protocolLabel ? ` (${protocolLabel})` : ""} · ${metricText}`.trim();

              return (
                <g
                  key={node.id}
                  role={selectable ? "button" : "img"}
                  tabIndex={selectable ? 0 : undefined}
                  aria-label={accessibleName}
                  data-testid={`graph-node-${node.id}`}
                  data-step-status={status}
                  transform={`translate(${x}, ${y})`}
                  opacity={isDimmedNode ? 0.78 : 1}
                  className={selectable ? "cursor-pointer" : undefined}
                  style={{ transition: "opacity 150ms ease" }}
                  onMouseEnter={() => onHoverStep(node.id)}
                  onMouseLeave={() => onHoverStep(null)}
                  onFocus={() => onHoverStep(node.id)}
                  onBlur={() => onHoverStep(null)}
                  onClick={selectable ? () => onSelectStep(node.id) : undefined}
                  onKeyDown={!selectable ? undefined : (e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onSelectStep(node.id);
                    } else if (e.key === " ") {
                      e.preventDefault();
                    }
                  }}
                  onKeyUp={!selectable ? undefined : (e) => {
                    if (e.key === " ") {
                      e.preventDefault();
                      onSelectStep(node.id);
                    }
                  }}
                >
                  <title>{accessibleName}</title>
                  <rect
                    x={0}
                    y={0}
                    width={width}
                    height={height}
                    rx={6}
                    fill={cardFill}
                    stroke={cardStroke}
                    strokeWidth={cardStrokeWidth}
                  />

                  {/* Top Row (y=21): #stepIndex + protocol + optional ×N | Right: tabular metric + 6px status dot */}
                  <rect
                    x={10}
                    y={10}
                    width={stepPillWidth}
                    height={16}
                    rx={3}
                    fill={status === "executed" ? "rgba(137, 194, 110, 0.12)" : "#21242b"}
                    stroke={status === "executed" ? "rgba(137, 194, 110, 0.35)" : "#2f333d"}
                    strokeWidth={0.85}
                  />
                  <text
                    x={10 + stepPillWidth / 2}
                    y={21}
                    textAnchor="middle"
                    fill={stepPillTextColor}
                    fontSize={9.5}
                    fontWeight={600}
                    style={{ fontFamily: "var(--font-mono)" }}
                  >
                    {stepNumStr}
                  </text>

                  {displayProtocol && (
                    <text
                      x={protocolStartX}
                      y={21}
                      fill="#b4b9c2"
                      fontSize={10.5}
                      fontWeight={500}
                      style={{ fontFamily: "var(--font-sans)" }}
                    >
                      {displayProtocol}
                    </text>
                  )}

                  {hasLoopTag && (
                    <g transform={`translate(${loopTagX}, 10.5)`}>
                      <rect
                        x={0}
                        y={0}
                        width={loopTagWidth}
                        height={15}
                        rx={3}
                        fill="rgba(122, 167, 232, 0.12)"
                        stroke="rgba(122, 167, 232, 0.4)"
                        strokeWidth={0.85}
                      />
                      <text
                        x={loopTagWidth / 2}
                        y={10.5}
                        textAnchor="middle"
                        fill="#7aa7e8"
                        fontSize={9}
                        fontWeight={600}
                        style={{ fontFamily: "var(--font-mono)" }}
                      >
                        {loopTagText}
                      </text>
                    </g>
                  )}

                  <text
                    x={width - 20}
                    y={21}
                    textAnchor="end"
                    fill="#cfd2d8"
                    fontSize={11}
                    fontWeight={600}
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {metricText}
                  </text>

                  <circle
                    cx={width - 11}
                    cy={17.5}
                    r={3}
                    fill={statusDotColor}
                  />

                  {/* Bottom Row (y=44): Dedicated full 176px width exclusively for action title */}
                  <text
                    x={10}
                    y={44}
                    fill="#d5d8de"
                    fontSize={11.5}
                    fontWeight={500}
                    style={{ fontFamily: "var(--font-sans)" }}
                  >
                    {shortTitle}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}

export default StrategyFlowGraph;
