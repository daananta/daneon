export type DrawingToolId =
  | "cursor"
  | "trendline"
  | "hline"
  | "fib"
  | "rect"
  | "measure"
  | "long-position";

export type DrawingLineWidth = 1 | 2 | 3;
export type DrawingLineStyle = "solid" | "dashed";

export interface DrawingAnchor {
  time: number; // unix seconds
  price: number;
}

export interface ChartDrawingItem {
  id: string;
  tool: Exclude<DrawingToolId, "cursor">;
  anchors: DrawingAnchor[];
  color?: string;
  lineWidth?: DrawingLineWidth;
  lineStyle?: DrawingLineStyle;
  locked?: boolean;
}

export const DRAWING_COLOR_PRESETS: readonly string[] = [
  "#38bdf8",
  "#22c55e",
  "#ef4444",
  "#f59e0b",
  "#f4f4f5",
];

export const FIB_RETRACEMENT_LEVELS: ReadonlyArray<{
  ratio: number;
  label: string;
  color: string;
}> = [
  { ratio: 0, label: "0%", color: "#94a3b8" },
  { ratio: 0.236, label: "23.6%", color: "#38bdf8" },
  { ratio: 0.382, label: "38.2%", color: "#22c55e" },
  { ratio: 0.5, label: "50%", color: "#f59e0b" },
  { ratio: 0.618, label: "61.8%", color: "#a78bfa" },
  { ratio: 0.786, label: "78.6%", color: "#f472b6" },
  { ratio: 1, label: "100%", color: "#94a3b8" },
];
