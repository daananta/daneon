import { USD_PEGGED_SYMBOLS } from "./solana-assets";
import { effectiveFeeBps } from "./market-risk/pool-fees";
import { completeGraph, matchesCapturedMarket, projectionReasons } from "./strategy-ir/execution-availability";
import { z } from "zod";
import { normalizeSpotAssetSymbol, replayBindingIssue, requiresLpReplay } from "./genui/replay-binding";
export { replayBindingIssue } from "./genui/replay-binding";
import { DAY_SECONDS, ReplayMarketSchema, replayOpen, sameReplayMarket } from "./genui/replay-series";
import {
  evaluateHistoricalBacktest,
  type EvaluatedHistoricalBacktestWidget,
  type HistoricalCandlePoint,
  type HistoricalGoldPoint,
} from "@/lib/genui/historical-backtest";
import type { SolanaPool } from "@/lib/types";

export type {
  EvaluatedHistoricalBacktestWidget,
  HistoricalCandlePoint,
  HistoricalGoldPoint,
};

// 1. Safe Recursive-Descent Formula Evaluator (zero eval / zero new Function)

export interface FormulaEvalResult {
  value: number;
  ok: boolean;
  error?: string;
  domainWarnings?: string[];
}

const MAX_TOKENS = 300;
const MAX_AST_DEPTH = 40;
const MAX_FORMULA_LEN = 512;
const AST_CACHE_MAX_ENTRIES = 1_000;
const FORBIDDEN_IDS = new Set([
  "constructor", "prototype", "__proto__", "window", "globalThis",
  "process", "Function", "eval", "global", "self", "this",
]);
const SAFE_FNS = new Set([
  "min", "max", "abs", "sqrt", "pow", "round", "floor",
  "ceil", "log", "exp", "clamp", "if", "pct", "safeDiv",
]);

type Tok = { t: "num" | "id" | "op" | "p" | "c" | "q" | "col"; v: string };
type Ast =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "un"; op: "-" | "+" | "!"; a: Ast }
  | { k: "bin"; op: string; l: Ast; r: Ast }
  | { k: "ter"; c: Ast; a: Ast; b: Ast }
  | { k: "call"; fn: string; args: Ast[] };

const finite = (n: number): number => (!Number.isFinite(n) ? 0 : Object.is(n, -0) ? 0 : n);

function normalizeExpr(raw: string): string {
  return raw
    .trim()
    .replace(/^=(?!=)\s*/, "")
    .replace(/\bMath\.(max|min|abs|sqrt|pow|round|floor|ceil|log|exp)\b/g, "$1")
    .replace(/\*\*/g, "^")
    .replace(/===/g, "==")
    .replace(/!==/g, "!=");
}

function tokenize(expr: string): { tokens: Tok[]; error?: string } {
  const tokens: Tok[] = [];
  let i = 0;
  while (i < expr.length) {
    if (expr[i] <= " ") { i++; continue; }
    const rest = expr.slice(i);
    const numM = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (numM) {
      if (expr[i + numM[0].length] === ".") return { tokens: [], error: "Forbidden character: ." };
      tokens.push({ t: "num", v: numM[0] });
      i += numM[0].length;
    } else {
      const idM = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(rest);
      if (idM) {
        if (FORBIDDEN_IDS.has(idM[0])) return { tokens: [], error: `Forbidden identifier: ${idM[0]}` };
        tokens.push({ t: "id", v: idM[0] });
        i += idM[0].length;
      } else {
        const two = rest.slice(0, 2);
        const ch = expr[i];
        if (two === "<=" || two === ">=" || two === "==" || two === "!=" || two === "&&" || two === "||") {
          tokens.push({ t: "op", v: two });
          i += 2;
        } else if (ch === "(" || ch === ")") { tokens.push({ t: "p", v: ch }); i++; }
        else if (ch === ",") { tokens.push({ t: "c", v: ch }); i++; }
        else if (ch === "?") { tokens.push({ t: "q", v: ch }); i++; }
        else if (ch === ":") { tokens.push({ t: "col", v: ch }); i++; }
        else if ("+-*/%^<>!".includes(ch)) { tokens.push({ t: "op", v: ch }); i++; }
        else { return { tokens: [], error: `Forbidden character: ${ch}` }; }
      }
    }
    if (tokens.length > MAX_TOKENS) return { tokens: [], error: `Exceeds max tokens (${MAX_TOKENS})` };
  }
  return { tokens };
}

class Parser {
  private i = 0;
  private depth = 0;
  constructor(private readonly toks: Tok[]) {}
  private peek(): Tok | undefined { return this.toks[this.i]; }
  private next(): Tok | undefined { return this.toks[this.i++]; }
  private withDepth<T>(fn: () => T): T {
    if (++this.depth > MAX_AST_DEPTH) throw new Error(`Exceeds max AST depth (${MAX_AST_DEPTH})`);
    const out = fn();
    this.depth--;
    return out;
  }
  parse(): Ast {
    const node = this.ternary();
    if (this.i < this.toks.length) throw new Error(`Unexpected token: ${this.toks[this.i].v}`);
    return node;
  }
  private ternary(): Ast {
    const c = this.binOps(0);
    if (this.peek()?.t !== "q") return c;
    this.next();
    return this.withDepth(() => {
      const a = this.ternary();
      if (this.next()?.t !== "col") throw new Error("Expected ':' in ternary");
      return { k: "ter", c, a, b: this.ternary() };
    });
  }
  private static readonly LEVELS: string[][] = [
    ["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"],
  ];
  private binOps(level: number): Ast {
    const nextFn = () => (level + 1 < Parser.LEVELS.length ? this.binOps(level + 1) : this.unary());
    let left = nextFn();
    const ops = Parser.LEVELS[level];
    while (this.peek()?.t === "op" && ops.includes(this.peek()!.v)) {
      left = { k: "bin", op: this.next()!.v, l: left, r: nextFn() };
    }
    return left;
  }
  private unary(): Ast {
    const t = this.peek();
    if (t?.t === "op" && (t.v === "-" || t.v === "+" || t.v === "!")) {
      this.next();
      return this.withDepth(() => ({ k: "un", op: t.v as "-" | "+" | "!", a: this.unary() }));
    }
    const left = this.primary();
    if (this.peek()?.t === "op" && this.peek()!.v === "^") {
      this.next();
      return this.withDepth(() => ({ k: "bin", op: "^", l: left, r: this.unary() }));
    }
    return left;
  }
  private primary(): Ast {
    const t = this.next();
    if (!t) throw new Error("Unexpected end of formula");
    if (t.t === "num") return { k: "num", v: Number(t.v) };
    if (t.t === "p" && t.v === "(") {
      return this.withDepth(() => {
        const inner = this.ternary();
        const cl = this.next();
        if (cl?.t !== "p" || cl.v !== ")") throw new Error("Unclosed parenthesis");
        return inner;
      });
    }
    if (t.t === "id") {
      if (this.peek()?.t === "p" && this.peek()!.v === "(") {
        if (!SAFE_FNS.has(t.v)) throw new Error(`Unknown function: ${t.v}`);
        this.next();
        return this.withDepth(() => {
          const args: Ast[] = [];
          if (!(this.peek()?.t === "p" && this.peek()!.v === ")")) {
            args.push(this.ternary());
            while (this.peek()?.t === "c") { this.next(); args.push(this.ternary()); }
          }
          const cl = this.next();
          if (cl?.t !== "p" || cl.v !== ")") throw new Error(`Unclosed call: ${t.v}`);
          return { k: "call", fn: t.v, args };
        });
      }
      if (t.v === "true") return { k: "num", v: 1 };
      if (t.v === "false") return { k: "num", v: 0 };
      return { k: "var", name: t.v };
    }
    throw new Error(`Unexpected token: ${t.v}`);
  }
}

function evalAst(
  n: Ast,
  scope: Record<string, number>,
  strict = false,
  warnings?: Set<string>,
): number {
  const checked = (val: number, opLabel: string): number => {
    if (!Number.isFinite(val)) {
      if (strict) throw new Error(`Non-finite result in ${opLabel}`);
      warnings?.add(`Non-finite result in ${opLabel}`);
      return 0;
    }
    return Object.is(val, -0) ? 0 : val;
  };
  if (n.k === "num") return checked(n.v, "number");
  if (n.k === "var") {
    if (!Object.prototype.hasOwnProperty.call(scope, n.name)) throw new Error(`Unknown identifier: ${n.name}`);
    return checked(scope[n.name], n.name);
  }
  if (n.k === "un") {
    const v = evalAst(n.a, scope, strict, warnings);
    return n.op === "-" ? checked(-v, "unary-") : n.op === "+" ? v : v === 0 ? 1 : 0;
  }
  if (n.k === "ter") return evalAst(n.c, scope, strict, warnings) !== 0 ? evalAst(n.a, scope, strict, warnings) : evalAst(n.b, scope, strict, warnings);
  if (n.k === "bin") {
    if (n.op === "&&") return evalAst(n.l, scope, strict, warnings) !== 0 && evalAst(n.r, scope, strict, warnings) !== 0 ? 1 : 0;
    if (n.op === "||") return evalAst(n.l, scope, strict, warnings) !== 0 || evalAst(n.r, scope, strict, warnings) !== 0 ? 1 : 0;
    const l = evalAst(n.l, scope, strict, warnings);
    const r = evalAst(n.r, scope, strict, warnings);
    switch (n.op) {
      case "+": return checked(l + r, "+");
      case "-": return checked(l - r, "-");
      case "*": return checked(l * r, "*");
      case "/":
        if (r === 0) {
          if (strict) throw new Error("Division by zero");
          warnings?.add("Division by zero");
          return 0;
        }
        return checked(l / r, "/");
      case "%":
        if (r === 0) {
          if (strict) throw new Error("Modulo by zero");
          warnings?.add("Modulo by zero");
          return 0;
        }
        return checked(l % r, "%");
      case "^": return checked(Math.pow(l, r), "^");
      case "<": return l < r ? 1 : 0;
      case "<=": return l <= r ? 1 : 0;
      case ">": return l > r ? 1 : 0;
      case ">=": return l >= r ? 1 : 0;
      case "==": return l === r ? 1 : 0;
      case "!=": return l !== r ? 1 : 0;
      default: throw new Error(`Unknown operator: ${n.op}`);
    }
  }
  if (n.fn === "if") {
    if (n.args.length < 2) throw new Error("if() requires at least 2 arguments");
    return evalAst(n.args[0], scope, strict, warnings) !== 0
      ? evalAst(n.args[1], scope, strict, warnings)
      : n.args.length >= 3 ? evalAst(n.args[2], scope, strict, warnings) : 0;
  }
  const a = n.args.map((x) => evalAst(x, scope, strict, warnings));
  switch (n.fn) {
    case "min": if (!a.length) throw new Error("min() requires >=1 arg"); return checked(Math.min(...a), "min");
    case "max": if (!a.length) throw new Error("max() requires >=1 arg"); return checked(Math.max(...a), "max");
    case "abs": return checked(Math.abs(a[0] ?? 0), "abs");
    case "sqrt": {
      const arg = a[0] ?? 0;
      if (arg < 0) {
        if (strict) throw new Error(`sqrt() negative domain error (${arg})`);
        warnings?.add("sqrt() negative domain error");
        return 0;
      }
      return arg === 0 ? 0 : checked(Math.sqrt(arg), "sqrt");
    }
    case "pow": return checked(Math.pow(a[0] ?? 0, a[1] ?? 0), "pow");
    case "round": {
      const x = a[0] ?? 0;
      if (a.length >= 2) {
        const p = Math.pow(10, Math.min(Math.max(Math.round(a[1]), 0), 10));
        return checked(Math.round(x * p) / p, "round");
      }
      return checked(Math.round(x), "round");
    }
    case "floor": return checked(Math.floor(a[0] ?? 0), "floor");
    case "ceil": return checked(Math.ceil(a[0] ?? 0), "ceil");
    case "log": {
      const arg = a[0] ?? 0;
      if (arg <= 0) {
        if (strict) throw new Error(`log() non-positive domain error (${arg})`);
        warnings?.add("log() non-positive domain error");
        return 0;
      }
      return checked(Math.log(arg), "log");
    }
    case "exp": return checked(Math.exp(a[0] ?? 0), "exp");
    case "clamp": {
      const lo = a[1] ?? 0;
      const hi = a[2] ?? lo;
      return checked(Math.min(Math.max(a[0] ?? 0, Math.min(lo, hi)), Math.max(lo, hi)), "clamp");
    }
    case "pct": return (a[1] ?? 0) === 0 ? 0 : checked(((a[0] ?? 0) / a[1]) * 100, "pct");
    case "safeDiv": return (a[1] ?? 0) === 0 ? checked(a[2] ?? 0, "safeDiv") : checked((a[0] ?? 0) / a[1], "safeDiv");
    default: throw new Error(`Unknown function: ${n.fn}`);
  }
}

const astParseCache = new Map<string, Ast>();

function parseFormula(norm: string): { ast?: Ast; error?: string } {
  if (norm.length > MAX_FORMULA_LEN) {
    return { error: `Exceeds max formula length (${MAX_FORMULA_LEN})` };
  }
  const cached = astParseCache.get(norm);
  if (cached) {
    astParseCache.delete(norm);
    astParseCache.set(norm, cached);
    return { ast: cached };
  }
  const { tokens, error } = tokenize(norm);
  if (error) return { error };
  if (!tokens.length) return { error: "Formula is empty" };
  try {
    const ast = new Parser(tokens).parse();
    if (astParseCache.size >= AST_CACHE_MAX_ENTRIES) {
      const oldestKey = astParseCache.keys().next().value;
      if (oldestKey !== undefined) astParseCache.delete(oldestKey);
    }
    astParseCache.set(norm, ast);
    return { ast };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Formula error" };
  }
}

export function evaluateSafeFormula(
  expr: string,
  scope: Record<string, number>,
  options?: { strict?: boolean },
): FormulaEvalResult {
  if (typeof expr !== "string") return { value: 0, ok: false, error: "Formula must be a string" };
  if (expr.length > MAX_FORMULA_LEN * 2) {
    return { value: 0, ok: false, error: `Exceeds max formula length (${MAX_FORMULA_LEN})` };
  }
  const norm = normalizeExpr(expr);
  if (!norm) return { value: 0, ok: false, error: "Formula is empty" };
  const { ast, error } = parseFormula(norm);
  if (error || !ast) return { value: 0, ok: false, error: error ?? "Formula error" };
  const strict = Boolean(options?.strict);
  const warnings = new Set<string>();
  try {
    const val = finite(evalAst(ast, scope, strict, warnings));
    return warnings.size > 0
      ? { value: val, ok: true, domainWarnings: Array.from(warnings) }
      : { value: val, ok: true };
  } catch (err) {
    return { value: 0, ok: false, error: err instanceof Error ? err.message : "Formula error" };
  }
}

// 2. Schema, Types & Defensive Normalizer

export const GenUiValueFormatSchema = z.enum([
  "usd", "usd_signed", "pct", "pct_signed", "price", "number", "days", "vnd",
]);
export type GenUiValueFormat = z.infer<typeof GenUiValueFormatSchema>;

export const GenUiColorSchema = z.enum(["sky", "emerald", "rose", "amber", "violet"]);
export type GenUiColor = z.infer<typeof GenUiColorSchema>;
export type GenUiTone = "positive" | "negative" | "warning" | "info" | "neutral";

export const GenUiInputSpecSchema = z.object({
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(60),
  kind: z.enum(["slider", "number", "toggle"]),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().finite().positive(),
  defaultValue: z.number().finite(),
  unit: z.string().max(16).optional(),
  tier: z.enum(["core", "advanced"]).optional(),
});
export type GenUiInputSpec = z.infer<typeof GenUiInputSpecSchema>;

export const GenUiComputedVarSchema = z.object({
  key: z.string().min(1).max(40),
  formula: z.string().min(1).max(500),
  label: z.string().max(60).optional(),
});
export type GenUiComputedVar = z.infer<typeof GenUiComputedVarSchema>;

const BalanceReading = z.object({
  source: z.enum(["mainnet-rpc", "demo-wallet"]),
  observedAt: z.number().int().positive().max(8_640_000_000_000_000),
  slot: z.number().int().positive().optional(),
});

export const GenUiWidgetSpecSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("kpi-grid"),
    title: z.string().max(80).optional(),
    items: z.array(z.object({
      label: z.string().min(1).max(60),
      formula: z.string().min(1).max(500),
      format: GenUiValueFormatSchema,
      toneFormula: z.string().max(300).optional(),
      positiveWhen: z.enum(["gt0", "lt0", "neutral"]).optional(),
      subtitle: z.string().max(80).optional(),
    })).min(1).max(8),
  }),
  z.object({
    type: z.literal("alert"),
    conditionFormula: z.string().min(1).max(500),
    severity: z.enum(["danger", "warning", "ok", "info"]),
    title: z.string().min(1).max(80),
    message: z.string().min(1).max(240),
    metricFormula: z.string().max(300).optional(),
    metricFormat: GenUiValueFormatSchema.optional(),
  }),
  z.object({
    type: z.literal("gauge"),
    label: z.string().min(1).max(80),
    valueFormula: z.string().min(1).max(500),
    min: z.number().finite(),
    max: z.number().finite(),
    warnAt: z.number().finite().optional(),
    dangerAt: z.number().finite().optional(),
    invertDanger: z.boolean().optional(),
    format: GenUiValueFormatSchema,
    caption: z.string().max(160).optional(),
  }),
  z.object({
    type: z.literal("scenario-table"),
    title: z.string().min(1).max(80),
    rowVar: z.string().min(1).max(40),
    rowValues: z.array(z.number().finite()).min(1).max(16),
    rowLabel: z.string().max(40).optional(),
    rowLabelFormat: GenUiValueFormatSchema.optional(),
    columns: z.array(z.object({
      label: z.string().min(1).max(50),
      formula: z.string().min(1).max(500),
      format: GenUiValueFormatSchema,
      highlightNegative: z.boolean().optional(),
    })).min(1).max(6),
  }),
  z.object({
    type: z.literal("chart"),
    title: z.string().min(1).max(80),
    chartType: z.enum(["area", "line", "bar"]),
    xVar: z.string().min(1).max(40),
    xMinFormula: z.string().max(300).optional(),
    xMaxFormula: z.string().max(300).optional(),
    xMin: z.number().finite().optional(),
    xMax: z.number().finite().optional(),
    steps: z.number().int().min(2).max(60).optional(),
    xLabel: z.string().max(50).optional(),
    xFormat: GenUiValueFormatSchema.optional(),
    yFormat: GenUiValueFormatSchema.optional(),
    referenceXFormula: z.string().max(300).optional(),
    referenceXLabel: z.string().max(40).optional(),
    secondaryReferenceXFormula: z.string().max(300).optional(),
    secondaryReferenceXLabel: z.string().max(40).optional(),
    secondaryReferenceColor: z.string().max(32).optional(),
    zeroLine: z.boolean().optional(),
    series: z.array(z.object({
      key: z.string().min(1).max(40),
      label: z.string().min(1).max(50),
      formula: z.string().min(1).max(500),
      color: GenUiColorSchema.optional(),
    })).min(1).max(5),
  }),
  z.object({
    type: z.literal("breakdown"),
    title: z.string().min(1).max(80),
    items: z.array(z.object({
      label: z.string().min(1).max(60),
      formula: z.string().min(1).max(500),
      format: GenUiValueFormatSchema,
      color: GenUiColorSchema.optional(),
    })).min(1).max(8),
  }),
  z.object({
    type: z.literal("historical-backtest"),
    title: z.string().min(1).max(80),
    strategy: z.enum(["clmm-lp", "spot-lp-hedge", "dca", "wallet-rebalance"]),
    symbol: z.string().min(1).max(20),
    source: z.string().max(96).optional(),
    market: ReplayMarketSchema.optional(),
    isSyntheticFallback: z.boolean().optional(),
    capitalVar: z.string().max(40).optional(),
    capitalSide: z.enum(["base", "quote"]).optional(),
    rangeVar: z.string().max(40).optional(),
    defaultRangePct: z.number().finite().positive().optional(),
    lowerRangeVar: z.string().max(40).optional(),
    upperRangeVar: z.string().max(40).optional(),
    baseAprVar: z.string().max(40).optional(),
    hedgeWeightVar: z.string().max(40).optional(),
    lpWeightVar: z.string().max(40).optional(),
    goldShareVar: z.string().max(40).optional(),
    goldShareOfHedge: z.number().min(0).max(1).optional(),
    sellableUsd: z.number().finite().min(0).optional(),
    riskyBeforeUsd: z.number().finite().min(0).optional(),
    goldBeforeUsd: z.number().finite().min(0).optional(),
    stableBeforeUsd: z.number().finite().min(0).optional(),
    rebalanceDirection: z
      .enum(["derisk-to-defense", "deploy-from-stable", "deploy-from-gold"])
      .optional(),
    strategyLabel: z.string().max(60).optional(),
    benchmarkLabel: z.string().max(60).optional(),
    candles: z.array(z.object({
      t: z.number().finite(),
      d: z.string().max(20),
      c: z.number().finite().positive(),
      quoteUsd: z.number().finite().positive().optional(),
      baseUsd: z.number().finite().positive().optional(),
      directQuoteUsd: z.number().finite().positive().optional(),
      h: z.number().finite().positive().optional(),
      l: z.number().finite().positive().optional(),
    })).min(0).max(120),
    goldCandles: z.array(z.object({
      t: z.number().finite(),
      c: z.number().finite().positive(),
    })).max(120).optional(),
  }),
  z.object({
    type: z.literal("strategy-cards"),
    title: z.string().min(1).max(80),
    crashShockPct: z.number().finite().min(-95).max(-1).optional(),
    options: z.array(z.object({
      id: z.string().min(1).max(32),
      tier: z.enum(["safe", "balanced", "yield"]),
      name: z.string().min(1).max(48),
      tagline: z.string().min(1).max(110),
      poolsSummary: z.string().min(1).max(120),
      allocationFormula: z.string().max(300).optional(),
      lpWeightFormula: z.string().min(1).max(300),
      goldWeightFormula: z.string().min(1).max(300),
      usdcWeightFormula: z.string().min(1).max(300),
      expectedYieldUsdFormula: z.string().min(1).max(300),
      effectiveAprFormula: z.string().min(1).max(300),
      crashLossUsdFormula: z.string().min(1).max(300),
      withinBudgetFormula: z.string().min(1).max(300),
      swapAmountUsdFormula: z.string().min(1).max(300),
      targetPoolAddress: z.string().max(80).optional(),
    })).min(2).max(4),
  }),
  z.object({
    type: z.literal("holdings-audit"),
    title: z.string().min(1).max(80),
    walletLabel: z.string().max(60).optional(),
    balance: BalanceReading.optional(),
    items: z.array(z.object({
      symbol: z.string().min(1).max(20),
      mint: z.string().max(64).optional(),
      valueUsd: z.number().finite().min(0),
      weightPct: z.number().finite().min(0).max(100),
      bucket: z.enum(["risky", "gold", "stable"]),
      tokenProgram: z.enum(["native-sol", "spl-token", "token-2022"]),
      exitSlippagePct: z.number().finite().nullable(),
      riskLevel: z.enum(["danger", "warning", "ok"]),
      flags: z.array(z.string().max(60)).max(5),
    })).min(1).max(10),
  }),
]);
export type GenUiWidgetSpec = z.infer<typeof GenUiWidgetSpecSchema>;
export type ChartWidgetSpec = Extract<GenUiWidgetSpec, { type: "chart" }>;

export const GenUiExecutionStepProtocolSchema = z.enum([
  "jupiter",
  "orca",
  "raydium",
  "meteora",
  "kamino",
  "jito",
  "reserve",
]);
export type GenUiExecutionStepProtocol = z.infer<
  typeof GenUiExecutionStepProtocolSchema
>;

export const GenUiExecutionStepActionSchema = z.enum([
  "swap",
  "lp",
  "borrow",
  "supply",
  "withdraw",
  "repay",
  "stake",
  "hold",
]);
export type GenUiExecutionStepAction = z.infer<
  typeof GenUiExecutionStepActionSchema
>;

export const GenUiExecutionStepFundingSourceSchema = z.enum([
  "wallet",
  "prior-step",
  "borrowed",
  "lp-prep",
]);
export type GenUiExecutionStepFundingSource = z.infer<
  typeof GenUiExecutionStepFundingSourceSchema
>;

export const GenUiExecutionEdgeKindSchema = z.enum([
  "handoff",
  "split",
  "merge",
  "conditional",
  "loop-back",
  "repay-target",
]);
export type GenUiExecutionEdgeKind = z.infer<
  typeof GenUiExecutionEdgeKindSchema
>;

export const GenUiExecutionEdgeSpecSchema = z.object({
  id: z.string().min(1).max(60).optional(),
  from: z.string().min(1).max(60),
  to: z.string().min(1).max(60),
  kind: GenUiExecutionEdgeKindSchema,
  label: z.string().max(64).optional(),
  amountFormula: z.string().max(500).optional(),
  sharePctFormula: z.string().max(300).optional(),
  conditionLabel: z.string().max(64).optional(),
});
export type GenUiExecutionEdgeSpec = z.infer<
  typeof GenUiExecutionEdgeSpecSchema
>;

export const GenUiExecutionStepSpecSchema = z.object({
  id: z.string().min(1).max(60),
  protocol: GenUiExecutionStepProtocolSchema,
  action: GenUiExecutionStepActionSchema,
  title: z.string().min(1).max(96),
  subtitle: z.string().max(220).optional(),
  inputSymbol: z.string().min(1).max(20),
  outputSymbol: z.string().min(1).max(20),
  amountFormula: z.string().min(1).max(500),
  rangeLowFormula: z.string().max(300).optional(),
  rangeHighFormula: z.string().max(300).optional(),
  conditionFormula: z.string().max(300).optional(),
  feedsLpStepId: z.string().max(60).optional(),
  fundedByPriorSell: z.boolean().optional(),
  fundingSource: GenUiExecutionStepFundingSourceSchema.optional(),
  dependsOnStepId: z.string().max(60).optional(),
  dependsOnStepIds: z.array(z.string().min(1).max(60)).max(6).optional(),
  branchGroup: z.string().min(1).max(40).optional(),
  loopIterations: z.number().int().min(1).max(20).optional(),
  tokenAmountFormula: z.string().max(500).optional(),
  tokenAmountUnit: z.string().max(20).optional(),
  collateralAmountFormula: z.string().max(500).optional(),
  collateralSymbol: z.string().max(20).optional(),
  secondaryInputSymbol: z.string().max(20).optional(),
  secondaryInputMint: z.string().max(64).optional(),
  inputMint: z.string().max(64).optional(),
  outputMint: z.string().max(64).optional(),
  poolAddress: z.string().max(80).optional(),
  deepLinkUrl: z
    .string()
    .max(240)
    .refine(
      (v) => {
        try {
          const parsed = new URL(v);
          return parsed.protocol === "https:" || parsed.protocol === "http:";
        } catch {
          return false;
        }
      },
      { message: "deepLinkUrl must use http(s)" },
    )
    .optional(),
  slippageBps: z.number().int().min(1).max(5000).optional(),
});
export type GenUiExecutionStepSpec = z.infer<
  typeof GenUiExecutionStepSpecSchema
>;

export const GenUiSemanticFidelitySchema = z.object({
  status: z.enum(["exact", "partial", "mismatch"]),
  checksPassed: z.number().int().min(0),
  checksTotal: z.number().int().min(1),
  missingProtocols: z.array(z.string()),
  missingParams: z.array(z.string()),
  missingDeliverables: z.array(z.string()),
  issues: z.array(z.string()),
});
export type GenUiSemanticFidelity = z.infer<typeof GenUiSemanticFidelitySchema>;

export const GenUiMathAuditSchema = z.object({
  verified: z.boolean(),
  checksPassed: z.number().int().min(0),
  checksTotal: z.number().int().min(1),
  boundaryPointsTested: z.number().int().min(0),
  issues: z.array(z.string()),
  hardErrors: z.array(z.string()).optional(),
  softWarnings: z.array(z.string()).optional(),
  repaired: z.boolean(),
  repairs: z.array(z.string()).optional(),
  engine: z.literal("ast-boundary-verifier-v1"),
  verifiedAt: z.number().finite(),
  semanticFidelity: GenUiSemanticFidelitySchema.optional(),
});
export type GenUiMathAudit = z.infer<typeof GenUiMathAuditSchema>;

export const GenUiStrategySourceSchema = z.object({
  planVersion: z.literal(2).optional(),
  executionBinding: z.string().max(100_000).optional(),
  inputLabels: z.record(z.string().max(64), z.string().min(1).max(64)).optional(),
  scenarioRows: z.record(z.string().max(64), z.array(z.number().finite().min(-95).max(500)).max(16)).optional(),
  widgetTitles: z.record(z.string().regex(/^\d+$/), z.string().min(1).max(120)).optional(),
  chartRange: z.record(z.string().regex(/^\d+$/), z.object({
    xMin: z.number().finite(),
    xMax: z.number().finite(),
  })).optional(),
  compiledLocale: z.enum(["vi", "en"]),
  ir: z.record(z.string(), z.unknown()),
  market: z.object({
    primaryPool: z.unknown().nullable(),
    pools: z.array(z.unknown()).max(16),
    ohlcvSource: z.string().max(120).optional(),
    multiPoolScan: z.unknown().optional(),
    risk: z.unknown().optional(),
    jupiter: z.unknown().optional(),
  }),
});
export type GenUiStrategySource = z.infer<typeof GenUiStrategySourceSchema>;

export const GenUiAppSpecSchema = z.object({
  projectionOnly: z.enum(projectionReasons).optional(),
  walletExecution: z.object({
    observedAt: z.number().int().positive(),
    binding: z.string().min(1).max(100_000),
  }).optional(),
  version: z.literal("1.0"),
  badge: z.string().min(1).max(60),
  subtitle: z.string().min(1).max(180),
  inputs: z.array(GenUiInputSpecSchema).max(12),
  computed: z.array(GenUiComputedVarSchema).max(60).optional(),
  widgets: z.array(GenUiWidgetSpecSchema).min(1).max(12),
  executionSteps: z.array(GenUiExecutionStepSpecSchema).max(16).optional(),
  executionEdges: z.array(GenUiExecutionEdgeSpecSchema).max(32).optional(),
  notes: z.string().max(300).optional(),
  specId: z.string().min(1).max(80).optional(),
  swapTargetSymbol: z.string().min(1).max(20).optional(),
  swapTargetPoolAddress: z.string().min(1).max(80).optional(),
  evaluatedSpotPriceUsd: z.number().finite().positive().optional(),
  evaluatedSpotSymbol: z.string().min(1).max(20).optional(),
  evaluatedSpotMint: z.string().min(32).max(48).optional(),
  mathAudit: GenUiMathAuditSchema.optional(),
  strategySource: GenUiStrategySourceSchema.optional(),
});
export type GenUiAppSpec = z.infer<typeof GenUiAppSpecSchema>;

export function validateGenUiSpec(
  spec: GenUiAppSpec,
  marketCtx?: Record<string, number>,
): { ok: boolean; errors: string[] } {
  const schemaCheck = GenUiAppSpecSchema.safeParse(spec);
  if (!schemaCheck.success) {
    return {
      ok: false,
      errors: schemaCheck.error.issues.map(
        (iss) => `${iss.path.join(".") || "spec"}: ${iss.message}`,
      ),
    };
  }
  const ctx = marketCtx ?? buildGenUiMarketContext(null);
  const evaluated = evaluateGenUiApp(schemaCheck.data, undefined, ctx);
  return {
    ok: evaluated.formulaErrors.length === 0,
    errors: evaluated.formulaErrors,
  };
}

const FORMAT_ALIASES: Record<string, GenUiValueFormat> = {
  usd: "usd", currency: "usd", dollar: "usd", usd_signed: "usd_signed", pnl: "usd_signed",
  pct: "pct", percent: "pct", percentage: "pct", pct_signed: "pct_signed", percent_signed: "pct_signed",
  price: "price", number: "number", days: "days", vnd: "vnd",
};
const COLOR_ALIASES: Record<string, GenUiColor> = {
  sky: "sky", blue: "sky", cyan: "sky", emerald: "emerald", green: "emerald", teal: "emerald",
  rose: "rose", red: "rose", pink: "rose", amber: "amber", yellow: "amber", orange: "amber",
  violet: "violet", purple: "violet", indigo: "violet",
};
const PALETTE: GenUiColor[] = ["sky", "emerald", "amber", "rose", "violet"];

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fb = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fb);
const num = (v: unknown, fb: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fb;
};
const optNum = (v: unknown): number | undefined => {
  const n = num(v, NaN);
  return Number.isFinite(n) ? n : undefined;
};
const normFmt = (v: unknown): GenUiValueFormat => FORMAT_ALIASES[str(v).toLowerCase()] ?? "number";
const normColor = (v: unknown): GenUiColor | undefined => COLOR_ALIASES[str(v).toLowerCase()];

function sanitizeKey(raw: unknown, fb: string): string {
  const trimmed = str(raw, fb);
  if (!trimmed) return "";
  const base = trimmed.replace(/[^a-zA-Z0-9_]/g, "_");
  let k = /^[a-zA-Z_]/.test(base) ? base : `v_${base}`;
  if (FORBIDDEN_IDS.has(k) || SAFE_FNS.has(k)) k = `v_${k}`;
  return k.slice(0, 40) || fb;
}

function normalizeWidget(raw: unknown): GenUiWidgetSpec | null {
  if (!isRec(raw)) return null;
  const type = str(raw.type);
  if (type === "kpi-grid" && Array.isArray(raw.items)) {
    const items = raw.items.filter(isRec).flatMap((it) => {
      const label = str(it.label), formula = str(it.formula);
      if (!label || !formula) return [];
      const pw = str(it.positiveWhen);
      const positiveWhen: "gt0" | "lt0" | "neutral" | undefined =
        pw === "gt0" || pw === "lt0" || pw === "neutral" ? pw : undefined;
      return [{
        label: label.slice(0, 60), formula: formula.slice(0, 500), format: normFmt(it.format),
        toneFormula: str(it.toneFormula).slice(0, 300) || undefined,
        positiveWhen,
        subtitle: str(it.subtitle).slice(0, 80) || undefined,
      }];
    }).slice(0, 8);
    return items.length ? { type: "kpi-grid", title: str(raw.title).slice(0, 80) || undefined, items } : null;
  }
  if (type === "alert") {
    const conditionFormula = str(raw.conditionFormula), title = str(raw.title);
    if (!conditionFormula || !title) return null;
    const s = str(raw.severity).toLowerCase();
    const severity = s === "danger" || s === "error" || s === "critical" ? "danger"
      : s === "warning" || s === "warn" ? "warning"
      : s === "ok" || s === "success" ? "ok" : "info";
    const metricFormula = str(raw.metricFormula).slice(0, 300) || undefined;
    return {
      type: "alert", conditionFormula: conditionFormula.slice(0, 500), severity,
      title: title.slice(0, 80), message: str(raw.message, title).slice(0, 240),
      metricFormula, metricFormat: metricFormula ? normFmt(raw.metricFormat) : undefined,
    };
  }
  if (type === "gauge") {
    const label = str(raw.label), valueFormula = str(raw.valueFormula);
    if (!label || !valueFormula) return null;
    const min = num(raw.min, 0);
    const maxRaw = num(raw.max, min + 100);
    return {
      type: "gauge", label: label.slice(0, 80), valueFormula: valueFormula.slice(0, 500),
      min, max: maxRaw <= min ? min + 100 : maxRaw,
      warnAt: optNum(raw.warnAt), dangerAt: optNum(raw.dangerAt),
      invertDanger: typeof raw.invertDanger === "boolean" ? raw.invertDanger : undefined,
      format: normFmt(raw.format), caption: str(raw.caption).slice(0, 160) || undefined,
    };
  }
  if (type === "scenario-table" && Array.isArray(raw.rowValues) && Array.isArray(raw.columns)) {
    const title = str(raw.title), rowVar = sanitizeKey(raw.rowVar, "");
    const rowValues = raw.rowValues.map((v) => num(v, NaN)).filter(Number.isFinite).slice(0, 16);
    const columns = raw.columns.filter(isRec).flatMap((c) => {
      const label = str(c.label), formula = str(c.formula);
      if (!label || !formula) return [];
      return [{
        label: label.slice(0, 50), formula: formula.slice(0, 500), format: normFmt(c.format),
        highlightNegative: typeof c.highlightNegative === "boolean" ? c.highlightNegative : undefined,
      }];
    }).slice(0, 6);
    if (!title || !rowVar || !rowValues.length || !columns.length) return null;
    return {
      type: "scenario-table", title: title.slice(0, 80), rowVar, rowValues, columns,
      rowLabel: str(raw.rowLabel).slice(0, 40) || undefined,
      rowLabelFormat: raw.rowLabelFormat ? normFmt(raw.rowLabelFormat) : undefined,
    };
  }
  if (type === "chart" && Array.isArray(raw.series)) {
    const title = str(raw.title), xVar = sanitizeKey(raw.xVar, "");
    const ct = str(raw.chartType);
    const series = raw.series.filter(isRec).flatMap((s, idx) => {
      const formula = str(s.formula);
      if (!formula) return [];
      const key = sanitizeKey(s.key, `s_${idx}`);
      return [{ key, label: str(s.label, key).slice(0, 50), formula: formula.slice(0, 500), color: normColor(s.color) }];
    }).slice(0, 5);
    if (!title || !xVar || !series.length) return null;
    const rawSteps = optNum(raw.steps);
    return {
      type: "chart", title: title.slice(0, 80),
      chartType: ct === "line" || ct === "bar" ? ct : "area", xVar, series,
      xMinFormula: str(raw.xMinFormula).slice(0, 300) || undefined,
      xMaxFormula: str(raw.xMaxFormula).slice(0, 300) || undefined,
      xMin: optNum(raw.xMin), xMax: optNum(raw.xMax),
      steps: rawSteps !== undefined ? Math.min(Math.max(Math.round(rawSteps), 2), 60) : undefined,
      xLabel: str(raw.xLabel).slice(0, 50) || undefined,
      xFormat: raw.xFormat ? normFmt(raw.xFormat) : undefined,
      yFormat: raw.yFormat ? normFmt(raw.yFormat) : undefined,
      referenceXFormula: str(raw.referenceXFormula).slice(0, 300) || undefined,
      referenceXLabel: str(raw.referenceXLabel).slice(0, 40) || undefined,
      secondaryReferenceXFormula: str(raw.secondaryReferenceXFormula).slice(0, 300) || undefined,
      secondaryReferenceXLabel: str(raw.secondaryReferenceXLabel).slice(0, 40) || undefined,
      secondaryReferenceColor: str(raw.secondaryReferenceColor).slice(0, 32) || undefined,
      zeroLine: typeof raw.zeroLine === "boolean" ? raw.zeroLine : undefined,
    };
  }
  if (type === "breakdown" && Array.isArray(raw.items)) {
    const title = str(raw.title);
    const items = raw.items.filter(isRec).flatMap((it) => {
      const label = str(it.label), formula = str(it.formula);
      if (!label || !formula) return [];
      return [{ label: label.slice(0, 60), formula: formula.slice(0, 500), format: normFmt(it.format), color: normColor(it.color) }];
    }).slice(0, 8);
    return title && items.length ? { type: "breakdown", title: title.slice(0, 80), items } : null;
  }
  if (type === "historical-backtest" && Array.isArray(raw.candles)) {
    const title = str(raw.title);
    const symbol = str(raw.symbol, "SOL").slice(0, 20);
    const stratRaw = str(raw.strategy);
    const strategy =
      stratRaw === "spot-lp-hedge" ||
      stratRaw === "dca" ||
      stratRaw === "wallet-rebalance"
        ? stratRaw
        : "clmm-lp";
    const market = ReplayMarketSchema.optional().safeParse(raw.market);
    const candles = raw.candles
      .filter(isRec)
      .flatMap((c) => {
        const t = num(c.t, NaN);
        const close = num(c.c, NaN);
        const open = market.success && market.data ? replayOpen(t, market.data) : undefined;
        const d = market.success && market.data ? open?.d : str(c.d);
        if (!Number.isFinite(t) || !Number.isFinite(close) || close <= 0 || !d) return [];
        const h = optNum(c.h);
        const l = optNum(c.l);
        const quoteUsd = optNum(c.quoteUsd);
        const baseUsd = optNum(c.baseUsd);
        const directQuoteUsd = optNum(c.directQuoteUsd);
        if ((c.h !== undefined && (h === undefined || h <= 0)) ||
            (c.l !== undefined && (l === undefined || l <= 0)) ||
            (c.baseUsd !== undefined && (baseUsd === undefined || baseUsd <= 0)) ||
            (c.directQuoteUsd !== undefined && (directQuoteUsd === undefined || directQuoteUsd <= 0)) ||
            (c.quoteUsd !== undefined && (quoteUsd === undefined || quoteUsd <= 0))) return [];
        return [{
          t: open?.t ?? t,
          d: d.slice(0, 20),
          c: close,
          ...(quoteUsd !== undefined ? { quoteUsd } : {}),
          ...(baseUsd !== undefined ? { baseUsd } : {}),
          ...(directQuoteUsd !== undefined ? { directQuoteUsd } : {}),
          ...(h !== undefined && h > 0 ? { h } : {}),
          ...(l !== undefined && l > 0 ? { l } : {}),
        }];
      })
      .slice(0, 120);
    if (!title) return null;
    const capitalSide = raw.capitalSide === "base" || raw.capitalSide === "quote" ? raw.capitalSide : undefined;
    const valid = stratRaw === strategy && market.success && raw.candles.length === candles.length && capitalSide === raw.capitalSide &&
      (raw.isSyntheticFallback === undefined || typeof raw.isSyntheticFallback === "boolean");
    const oneDay = market.success && market.data?.requestedDays === 1 && market.data.intervalSeconds === DAY_SECONDS;
    const normalizedCandles = valid && candles.length >= (oneDay ? 2 : 3) ? candles : [];
    const goldCandles = Array.isArray(raw.goldCandles)
      ? raw.goldCandles
          .filter(isRec)
          .flatMap((g) => {
            const t = num(g.t, NaN);
            const close = num(g.c, NaN);
            return Number.isFinite(t) && Number.isFinite(close) && close > 0
              ? [{ t, c: close }]
              : [];
          })
          .slice(0, 120)
      : undefined;
    const goldShare = optNum(raw.goldShareOfHedge);
    const defaultRangeRaw = optNum(raw.defaultRangePct);
    const rebalRaw = str(raw.rebalanceDirection);
    const rebalanceDirection =
      rebalRaw === "derisk-to-defense" ||
      rebalRaw === "deploy-from-stable" ||
      rebalRaw === "deploy-from-gold"
        ? rebalRaw
        : undefined;
    return {
      type: "historical-backtest",
      title: title.slice(0, 80),
      strategy,
      symbol,
      source: valid ? str(raw.source).slice(0, 96) || undefined : "invalid-candle",
      market: market.success ? market.data : undefined,
      isSyntheticFallback:
        typeof raw.isSyntheticFallback === "boolean" ? raw.isSyntheticFallback : undefined,
      capitalVar: sanitizeKey(raw.capitalVar, "") || undefined,
      capitalSide,
      rangeVar: sanitizeKey(raw.rangeVar, "") || undefined,
      defaultRangePct:
        defaultRangeRaw !== undefined && defaultRangeRaw > 0 ? defaultRangeRaw : undefined,
      lowerRangeVar: sanitizeKey(raw.lowerRangeVar, "") || undefined,
      upperRangeVar: sanitizeKey(raw.upperRangeVar, "") || undefined,
      baseAprVar: sanitizeKey(raw.baseAprVar, "") || undefined,
      hedgeWeightVar: sanitizeKey(raw.hedgeWeightVar, "") || undefined,
      lpWeightVar: sanitizeKey(raw.lpWeightVar, "") || undefined,
      goldShareVar: sanitizeKey(raw.goldShareVar, "") || undefined,
      goldShareOfHedge:
        goldShare !== undefined ? Math.min(1, Math.max(0, goldShare)) : undefined,
      sellableUsd: optNum(raw.sellableUsd),
      riskyBeforeUsd: optNum(raw.riskyBeforeUsd),
      goldBeforeUsd: optNum(raw.goldBeforeUsd),
      stableBeforeUsd: optNum(raw.stableBeforeUsd),
      rebalanceDirection,
      strategyLabel: str(raw.strategyLabel).slice(0, 60) || undefined,
      benchmarkLabel: str(raw.benchmarkLabel).slice(0, 60) || undefined,
      candles: normalizedCandles,
      ...(goldCandles && goldCandles.length >= 2 ? { goldCandles } : {}),
    };
  }
  if (type === "strategy-cards" && Array.isArray(raw.options)) {
    const title = str(raw.title);
    const options = raw.options
      .filter(isRec)
      .flatMap((o, idx) => {
        const name = str(o.name);
        const tagline = str(o.tagline, name);
        const poolsSummary = str(o.poolsSummary);
        const lpWeightFormula = str(o.lpWeightFormula);
        const goldWeightFormula = str(o.goldWeightFormula);
        const usdcWeightFormula = str(o.usdcWeightFormula);
        const expectedYieldUsdFormula = str(o.expectedYieldUsdFormula);
        const effectiveAprFormula = str(o.effectiveAprFormula);
        const crashLossUsdFormula = str(o.crashLossUsdFormula);
        const withinBudgetFormula = str(o.withinBudgetFormula);
        const swapAmountUsdFormula = str(o.swapAmountUsdFormula);
        if (
          !name ||
          !poolsSummary ||
          !lpWeightFormula ||
          !goldWeightFormula ||
          !usdcWeightFormula ||
          !expectedYieldUsdFormula ||
          !effectiveAprFormula ||
          !crashLossUsdFormula ||
          !withinBudgetFormula ||
          !swapAmountUsdFormula
        ) {
          return [];
        }
        const tr = str(o.tier);
        const tier: "safe" | "balanced" | "yield" =
          tr === "safe" || tr === "yield" ? tr : "balanced";
        return [{
          id: sanitizeKey(o.id, `opt_${idx}`),
          tier,
          name: name.slice(0, 48),
          tagline: tagline.slice(0, 110),
          poolsSummary: poolsSummary.slice(0, 120),
          allocationFormula: str(o.allocationFormula).slice(0, 300) || undefined,
          lpWeightFormula: lpWeightFormula.slice(0, 300),
          goldWeightFormula: goldWeightFormula.slice(0, 300),
          usdcWeightFormula: usdcWeightFormula.slice(0, 300),
          expectedYieldUsdFormula: expectedYieldUsdFormula.slice(0, 300),
          effectiveAprFormula: effectiveAprFormula.slice(0, 300),
          crashLossUsdFormula: crashLossUsdFormula.slice(0, 300),
          withinBudgetFormula: withinBudgetFormula.slice(0, 300),
          swapAmountUsdFormula: swapAmountUsdFormula.slice(0, 300),
          targetPoolAddress: str(o.targetPoolAddress).slice(0, 80) || undefined,
        }];
      })
      .slice(0, 4);
    const rawCrashShockPct =
      typeof raw.crashShockPct === "number" &&
      Number.isFinite(raw.crashShockPct) &&
      raw.crashShockPct <= -1 &&
      raw.crashShockPct >= -95
        ? Math.round(raw.crashShockPct)
        : undefined;
    return title && options.length >= 2
      ? {
          type: "strategy-cards",
          title: title.slice(0, 80),
          ...(rawCrashShockPct !== undefined ? { crashShockPct: rawCrashShockPct } : {}),
          options,
        }
      : null;
  }
  if (type === "holdings-audit" && Array.isArray(raw.items)) {
    const title = str(raw.title);
    const items = raw.items
      .filter(isRec)
      .flatMap((it) => {
        const symbol = str(it.symbol);
        if (!symbol) return [];
        const bucketRaw = str(it.bucket);
        const bucket: "risky" | "gold" | "stable" =
          bucketRaw === "gold" || bucketRaw === "stable" ? bucketRaw : "risky";
        const progRaw = str(it.tokenProgram);
        const tokenProgram: "native-sol" | "spl-token" | "token-2022" =
          progRaw === "native-sol" || progRaw === "token-2022"
            ? progRaw
            : "spl-token";
        const rlRaw = str(it.riskLevel);
        const riskLevel: "danger" | "warning" | "ok" =
          rlRaw === "danger" || rlRaw === "warning" ? rlRaw : "ok";
        const slip = it.exitSlippagePct === null ? null : optNum(it.exitSlippagePct) ?? null;
        const flags = Array.isArray(it.flags)
          ? it.flags.map((f) => str(f).slice(0, 60)).filter(Boolean).slice(0, 5)
          : [];
        return [{
          symbol: symbol.slice(0, 20),
          mint: str(it.mint).slice(0, 64) || undefined,
          valueUsd: Math.max(0, num(it.valueUsd, 0)),
          weightPct: Math.min(100, Math.max(0, num(it.weightPct, 0))),
          bucket,
          tokenProgram,
          exitSlippagePct: slip,
          riskLevel,
          flags,
        }];
      })
      .slice(0, 10);
    return title && items.length > 0
      ? {
          type: "holdings-audit",
          title: title.slice(0, 80),
          walletLabel: str(raw.walletLabel).slice(0, 60) || undefined,
          balance: BalanceReading.safeParse(raw.balance).data,
          items,
        }
      : null;
  }
  return null;
}

function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function normalizeAlignedStep(
  min: number,
  max: number,
  defaultValue: number,
  step: number,
): number {
  let resolved = step <= 0 ? Number(((max - min) / 100).toPrecision(2)) || 1 : step;
  const offset = defaultValue - min;
  const stepsFromMin = offset / resolved;
  if (Math.abs(stepsFromMin - Math.round(stepsFromMin)) <= 1e-6) {
    return resolved;
  }

  if (resolved > 1) {
    if (Number.isInteger(min) && Number.isInteger(defaultValue)) {
      if (Number.isInteger(resolved)) {
        const g = gcdInt(offset, resolved);
        return g >= 1 ? g : 1;
      }
      return 1;
    }
    const tenth = Number((resolved / 10).toPrecision(2));
    if (tenth > 0) {
      const r = offset / tenth;
      if (Math.abs(r - Math.round(r)) <= 1e-6) return tenth;
    }
    resolved = 0.1;
  }

  for (const clean of [0.5, 0.25, 0.1, 0.05, 0.01]) {
    if (clean <= resolved) {
      const r = offset / clean;
      if (Math.abs(r - Math.round(r)) <= 1e-6) return clean;
    }
  }
  return resolved;
}

const EXEC_PROTOCOL_ALIASES: Record<string, GenUiExecutionStepProtocol> = {
  jupiter: "jupiter",
  jup: "jupiter",
  orca: "orca",
  whirlpool: "orca",
  raydium: "raydium",
  meteora: "meteora",
  dlmm: "meteora",
  kamino: "kamino",
  jito: "jito",
  jitosol: "jito",
  marginfi: "reserve",
  mrgn: "reserve",
  drift: "reserve",
  reserve: "reserve",
  cash: "reserve",
  usdc: "reserve",
  hold: "reserve",
};

const EXEC_ACTION_ALIASES: Record<string, GenUiExecutionStepAction> = {
  swap: "swap",
  buy: "swap",
  sell: "swap",
  lp: "lp",
  "lp-deposit": "lp",
  deposit: "lp",
  borrow: "borrow",
  collateral: "borrow",
  supply: "supply",
  lend: "supply",
  earn: "supply",
  withdraw: "withdraw",
  redeem: "withdraw",
  repay: "repay",
  payback: "repay",
  stake: "stake",
  hold: "hold",
  reserve: "hold",
};

const STABLE_EXEC_SYMBOLS = new Set([...USD_PEGGED_SYMBOLS, "USD"]);
const TOKEN_QTY_FORMULA_RE =
  /(?:qty|quantity|tokens?|units?|sol(?:Qty|Sold|ToSell|Amount|Units?|Tokens?)|(?:tp\d*|sell|buy|stake|trim)[a-zA-Z0-9_]*Sol\b)/i;
const USD_NOTIONAL_FORMULA_RE =
  /(?:usd|dollar|notional|capital|equity|budget|value|val\b|cost|proceeds|borrow|debt|collateralUsd|legUsd|allocUsd)/i;
const PRICE_MULT_FORMULA_RE =
  /(?:\*\s*(?:[a-zA-Z0-9_]*(?:price|spotPrice|tp\d*Price|slPrice|entryPrice|exitPrice|targetPrice|simPrice|avgPrice|markPrice)|tp\d+)\b|\b(?:[a-zA-Z0-9_]*(?:price|spotPrice|tp\d*Price|slPrice|entryPrice|exitPrice|targetPrice|simPrice|avgPrice|markPrice)|tp\d+)\s*\*)/i;

const EXEC_FUNDING_SOURCE_ALIASES: Record<string, GenUiExecutionStepFundingSource> = {
  wallet: "wallet",
  equity: "wallet",
  principal: "wallet",
  "prior-step": "prior-step",
  prior_step: "prior-step",
  prior: "prior-step",
  chained: "prior-step",
  borrowed: "borrowed",
  borrow: "borrowed",
  debt: "borrowed",
  "lp-prep": "lp-prep",
  lp_prep: "lp-prep",
  prep: "lp-prep",
};

const EXEC_EDGE_KIND_ALIASES: Record<string, GenUiExecutionEdgeKind> = {
  handoff: "handoff",
  sequential: "handoff",
  next: "handoff",
  split: "split",
  branch: "split",
  "fan-out": "split",
  fan_out: "split",
  merge: "merge",
  join: "merge",
  converge: "merge",
  conditional: "conditional",
  condition: "conditional",
  exit: "conditional",
  "loop-back": "loop-back",
  loop_back: "loop-back",
  loopback: "loop-back",
  loop: "loop-back",
  cycle: "loop-back",
  "repay-target": "repay-target",
  repay_target: "repay-target",
  repay: "repay-target",
  "state-effect": "repay-target",
  state_effect: "repay-target",
  protect: "repay-target",
};

function normalizeExecutionEdge(
  raw: unknown,
  idx: number,
  seenIds: Set<string>,
): GenUiExecutionEdgeSpec | null {
  if (!isRec(raw)) return null;
  const from = str(raw.from ?? raw.source).slice(0, 60);
  const to = str(raw.to ?? raw.target).slice(0, 60);
  if (!from || !to) return null;

  const rawKind = str(raw.kind ?? raw.type, "handoff").toLowerCase();
  const kind: GenUiExecutionEdgeKind = EXEC_EDGE_KIND_ALIASES[rawKind] ?? "handoff";

  const rawId = str(raw.id);
  let id: string | undefined;
  if (rawId) {
    id = rawId.slice(0, 60);
    if (seenIds.has(id)) {
      const suffix = `_${idx + 1}`;
      id = `${id.slice(0, Math.max(1, 60 - suffix.length))}${suffix}`;
    }
    seenIds.add(id);
  }

  const label = str(raw.label).slice(0, 64) || undefined;
  const amountFormula = str(raw.amountFormula ?? raw.amountUsdFormula).slice(0, 500) || undefined;
  const sharePctFormula = str(raw.sharePctFormula).slice(0, 300) || undefined;
  const conditionLabel = str(raw.conditionLabel).slice(0, 64) || undefined;

  return {
    ...(id ? { id } : {}),
    from,
    to,
    kind,
    ...(label ? { label } : {}),
    ...(amountFormula ? { amountFormula } : {}),
    ...(sharePctFormula ? { sharePctFormula } : {}),
    ...(conditionLabel ? { conditionLabel } : {}),
  };
}

function normalizeExecutionStep(
  raw: unknown,
  idx: number,
  seenIds: Set<string>,
): GenUiExecutionStepSpec | null {
  if (!isRec(raw)) return null;
  let amountFormula = str(raw.amountFormula ?? raw.amountUsdFormula);
  const title = str(raw.title);
  if (!amountFormula || !title) return null;

  const rawProto = str(raw.protocol, "jupiter").toLowerCase();
  const isExternalMarginfi =
    rawProto.includes("marginfi") || rawProto.includes("mrgn");
  const isExternalDrift = rawProto.includes("drift");
  const protocol: GenUiExecutionStepProtocol =
    EXEC_PROTOCOL_ALIASES[rawProto] ??
    (rawProto.includes("orca")
      ? "orca"
      : rawProto.includes("raydium")
        ? "raydium"
        : rawProto.includes("meteora")
          ? "meteora"
          : rawProto.includes("kamino")
            ? "kamino"
            : rawProto.includes("jito")
              ? "jito"
              : isExternalMarginfi ||
                  isExternalDrift ||
                  rawProto.includes("reserve") ||
                  rawProto.includes("hold")
                ? "reserve"
                : "jupiter");

  const rawAct = str(raw.action ?? raw.actionKind).toLowerCase();
  const rawInSym = str(raw.inputSymbol);
  const rawOutSym = str(raw.outputSymbol);
  const stepMetaText = `${title} ${str(raw.subtitle)} ${rawInSym} ${rawOutSym}`;
  const isStableInputHint = STABLE_EXEC_SYMBOLS.has(rawInSym.toUpperCase());
  const isKaminoVaultOutputHint = /^kSOL$/i.test(rawOutSym) ||
    (/^k/i.test(rawOutSym) && USD_PEGGED_SYMBOLS.has(rawOutSym.slice(1).toUpperCase()));
  const hasBorrowOrCollateralCue =
    /(?:\bborrow\b|\bdebt\b|\bltv\b|collateral|th[eế]\s*ch[aấ]p|(?<!\bcho\s+)\bvay\b)/i.test(
      stepMetaText,
    ) || Boolean(str(raw.collateralAmountFormula) || str(raw.collateralSymbol));

  const defaultAction: GenUiExecutionStepAction =
    protocol === "orca" || protocol === "raydium" || protocol === "meteora"
      ? "lp"
      : protocol === "kamino"
        ? (isStableInputHint || isKaminoVaultOutputHint) && !hasBorrowOrCollateralCue
          ? "supply"
          : "borrow"
        : protocol === "jito"
          ? "stake"
          : protocol === "reserve"
            ? isExternalMarginfi || isExternalDrift || hasBorrowOrCollateralCue
              ? "borrow"
              : "hold"
            : "swap";

  let action: GenUiExecutionStepAction =
    EXEC_ACTION_ALIASES[rawAct] ?? defaultAction;

  // Map Kamino deposit/hold (with stablecoin input / vault output and no borrow cue) -> action:"supply"
  // so Kamino supply/earn steps are NEVER rewritten to "reserve" or "borrow" or "lp"!
  if (
    protocol === "kamino" &&
    !hasBorrowOrCollateralCue &&
    ((rawAct === "deposit" && (isStableInputHint || isKaminoVaultOutputHint)) ||
      rawAct === "hold" ||
      rawAct === "supply" ||
      rawAct === "lend" ||
      rawAct === "earn")
  ) {
    action = "supply";
  }

  // All spot token swaps execute via Jupiter v6 (which routes across Orca/Raydium/Meteora liquidity);
  // keep DEX protocols strictly for 2-asset LP deposits, keep Kamino supply/hold on "kamino",
  // and keep non-Kamino cash holds on "reserve".
  const defaultInSym =
    action === "borrow"
      ? "jitoSOL"
      : action === "stake"
        ? "SOL"
        : action === "withdraw" && protocol === "kamino"
          ? "kUSDC"
          : "USDC";
  const inSymNorm = str(raw.inputSymbol, defaultInSym).slice(0, 20);
  const defaultOutSym =
    action === "hold" || action === "repay"
      ? inSymNorm
      : action === "supply"
        ? protocol === "kamino"
          ? `k${inSymNorm}`
          : inSymNorm
        : action === "withdraw"
          ? "USDC"
          : action === "borrow"
            ? "USDC"
            : protocol === "jito" && action === "stake"
              ? "jitoSOL"
              : "SOL";
  const outSymNorm = str(raw.outputSymbol, defaultOutSym).slice(0, 20);
  const effectiveProtocol: GenUiExecutionStepProtocol =
    action === "hold" && protocol !== "kamino"
      ? "reserve"
      : action === "swap" &&
          (protocol === "orca" || protocol === "raydium" || protocol === "meteora")
        ? "jupiter"
        : protocol;

  let id = sanitizeKey(raw.id, `step_${idx + 1}`);
  if (seenIds.has(id)) id = `${id}_${idx + 1}`.slice(0, 60);
  seenIds.add(id);

  const inputSymbol = inSymNorm;
  const outputSymbol = outSymNorm;
  const rangeLowFormula =
    str(raw.rangeLowFormula ?? raw.lowerRangeFormula ?? raw.rangeMinFormula).slice(0, 300) ||
    undefined;
  const rangeHighFormula =
    str(raw.rangeHighFormula ?? raw.upperRangeFormula ?? raw.rangeMaxFormula).slice(0, 300) ||
    undefined;
  const conditionFormula =
    str(raw.conditionFormula ?? raw.enabledFormula).slice(0, 300) || undefined;
  const feedsLpStepId = str(raw.feedsLpStepId).slice(0, 60) || undefined;
  const fundedByPriorSell = raw.fundedByPriorSell === true ? true : undefined;
  const rawFunding = str(raw.fundingSource).toLowerCase();
  const fundingSource: GenUiExecutionStepFundingSource | undefined =
    EXEC_FUNDING_SOURCE_ALIASES[rawFunding] ??
    (feedsLpStepId ? "lp-prep" : undefined);
  let dependsOnStepId = str(raw.dependsOnStepId).slice(0, 60) || undefined;
  let dependsOnStepIds: string[] | undefined;
  if (Array.isArray(raw.dependsOnStepIds)) {
    const deduped: string[] = [];
    const seenDepIds = new Set<string>();
    for (const item of raw.dependsOnStepIds) {
      const dep = str(item).slice(0, 60);
      if (!dep || dep === id || seenDepIds.has(dep)) continue;
      seenDepIds.add(dep);
      deduped.push(dep);
      if (deduped.length >= 6) break;
    }
    if (deduped.length > 0) {
      if (!dependsOnStepId) {
        dependsOnStepId = deduped[0];
      } else if (dependsOnStepId !== id && !seenDepIds.has(dependsOnStepId)) {
        deduped.unshift(dependsOnStepId);
        if (deduped.length > 6) deduped.length = 6;
      }
      dependsOnStepIds = deduped;
    }
  }
  const branchGroup = str(raw.branchGroup).slice(0, 40) || undefined;
  const rawLoopIterations = optNum(raw.loopIterations);
  const loopIterations =
    rawLoopIterations !== undefined && rawLoopIterations >= 1
      ? Math.min(20, Math.max(1, Math.round(rawLoopIterations)))
      : undefined;
  let tokenAmountFormula =
    str(raw.tokenAmountFormula ?? raw.inputQtyFormula).slice(0, 500) || undefined;
  let tokenAmountUnit = str(raw.tokenAmountUnit).slice(0, 20) || undefined;

  // Unit sanitizer: if inputSymbol is non-stable and tokenAmountFormula is missing while
  // amountFormula clearly evaluates a token-quantity var without multiplying by a price var,
  // migrate the raw expression to tokenAmountFormula + tokenAmountUnit and synthesize USD notional!
  const isNonStableSingleInput =
    !STABLE_EXEC_SYMBOLS.has(inputSymbol.trim().toUpperCase()) &&
    !inputSymbol.includes("+") &&
    !inputSymbol.includes("/");
  if (
    isNonStableSingleInput &&
    action !== "lp" &&
    !tokenAmountFormula &&
    TOKEN_QTY_FORMULA_RE.test(amountFormula) &&
    !USD_NOTIONAL_FORMULA_RE.test(amountFormula) &&
    !PRICE_MULT_FORMULA_RE.test(amountFormula)
  ) {
    const rawQtyExpr = amountFormula.slice(0, 480);
    tokenAmountFormula = rawQtyExpr;
    tokenAmountUnit = tokenAmountUnit ?? inputSymbol;
    amountFormula = `(${rawQtyExpr}) * spotPrice`.slice(0, 500);
  }
  const collateralAmountFormula =
    str(raw.collateralAmountFormula).slice(0, 500) || undefined;
  const collateralSymbol = str(raw.collateralSymbol).slice(0, 20) || undefined;
  const secondaryInputSymbol =
    str(raw.secondaryInputSymbol).slice(0, 20) || undefined;
  const secondaryInputMint =
    str(raw.secondaryInputMint).slice(0, 64) || undefined;
  const rawDeepLinkUrl = str(raw.deepLinkUrl).slice(0, 240);
  const deepLinkUrl = (() => {
    const candidate =
      rawDeepLinkUrl ||
      (isExternalMarginfi
        ? "https://app.marginfi.com"
        : isExternalDrift
          ? "https://app.drift.trade"
          : "");
    if (!candidate) return undefined;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return candidate;
      }
    } catch {
      return undefined;
    }
    return undefined;
  })();
  const slippageRaw = optNum(raw.slippageBps);
  const slippageBps =
    slippageRaw !== undefined
      ? Math.min(5000, Math.max(1, Math.round(slippageRaw)))
      : undefined;

  return {
    id,
    protocol: effectiveProtocol,
    action,
    title: title.slice(0, 96),
    subtitle: str(raw.subtitle).slice(0, 220) || undefined,
    inputSymbol,
    outputSymbol,
    amountFormula: amountFormula.slice(0, 500),
    ...(rangeLowFormula ? { rangeLowFormula } : {}),
    ...(rangeHighFormula ? { rangeHighFormula } : {}),
    ...(conditionFormula ? { conditionFormula } : {}),
    ...(feedsLpStepId ? { feedsLpStepId } : {}),
    ...(fundedByPriorSell ? { fundedByPriorSell } : {}),
    ...(fundingSource ? { fundingSource } : {}),
    ...(dependsOnStepId ? { dependsOnStepId } : {}),
    ...(dependsOnStepIds && dependsOnStepIds.length > 0 ? { dependsOnStepIds } : {}),
    ...(branchGroup ? { branchGroup } : {}),
    ...(loopIterations !== undefined ? { loopIterations } : {}),
    ...(tokenAmountFormula ? { tokenAmountFormula } : {}),
    ...(tokenAmountUnit ? { tokenAmountUnit } : {}),
    ...(collateralAmountFormula ? { collateralAmountFormula } : {}),
    ...(collateralSymbol ? { collateralSymbol } : {}),
    ...(secondaryInputSymbol ? { secondaryInputSymbol } : {}),
    ...(secondaryInputMint ? { secondaryInputMint } : {}),
    ...(str(raw.inputMint) ? { inputMint: str(raw.inputMint).slice(0, 64) } : {}),
    ...(str(raw.outputMint) ? { outputMint: str(raw.outputMint).slice(0, 64) } : {}),
    ...(str(raw.poolAddress) ? { poolAddress: str(raw.poolAddress).slice(0, 80) } : {}),
    ...(deepLinkUrl ? { deepLinkUrl } : {}),
    ...(slippageBps !== undefined ? { slippageBps } : {}),
  };
}

function sanitizeToggleInputLabel(rawLabel: string): string {
  // SSOT guard: strip raw code-like `(0=..., 1=...)` boolean notation from toggle labels
  // (e.g. "Execution Mode (0=Spot WIF, 1=LP SOL)" -> "LP SOL (Off = Spot WIF)").
  const match = /^(.*?)\s*\(\s*0\s*=\s*([^,)]+)\s*,\s*1\s*=\s*([^)]+)\s*\)\s*$/i.exec(
    rawLabel.trim(),
  );
  if (!match) return rawLabel;
  const offLabel = match[2].trim();
  const onLabel = match[3].trim();
  if (!offLabel || !onLabel) return rawLabel;
  const isVi =
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]|\b(?:phương|thực|tắt|bật)\b/i.test(
      rawLabel,
    );
  const cleaned = isVi
    ? `Thực thi ${onLabel} (tắt = ${offLabel})`
    : `Execute ${onLabel} (Off = ${offLabel})`;
  return cleaned.slice(0, 60);
}

export function parseAndNormalizeGenUiAppSpec(raw: unknown): GenUiAppSpec | null {
  if (!isRec(raw) || !Array.isArray(raw.widgets)) return null;
  const seen = new Set<string>();
  const allNormalizedInputs: GenUiInputSpec[] = (Array.isArray(raw.inputs) ? raw.inputs : [])
    .filter(isRec)
    .slice(0, 24)
    .map((inp, idx) => {
      let key = sanitizeKey(inp.key, `input_${idx}`);
      if (seen.has(key)) key = `${key}_${idx}`.slice(0, 40);
      seen.add(key);
      const k = str(inp.kind);
      const kind: GenUiInputSpec["kind"] = k === "number" || k === "toggle" ? k : "slider";
      const rawLabel = str(inp.label, key);
      const label = (
        kind === "toggle" ? sanitizeToggleInputLabel(rawLabel) : rawLabel
      ).slice(0, 60);
      const min = kind === "toggle" ? 0 : num(inp.min, 0);
      const rawMax = kind === "toggle" ? 1 : num(inp.max, min + 100);
      let max = rawMax;
      let step = kind === "toggle" ? 1 : num(inp.step, 1);
      if (kind !== "toggle") {
        if (max <= min) max = min + (step > 0 ? step * 10 : 100);
        if (step <= 0) step = Number(((max - min) / 100).toPrecision(2)) || 1;
      }
      const dv = num(inp.defaultValue, min);
      // Guarantee headroom (>= 1.5x defaultValue) on live-derived APR/yield sliders so they never boot pinned at 100% max
      if (
        kind === "slider" &&
        rawMax > min &&
        dv > min &&
        dv <= rawMax &&
        /(?:apr|apy|pool_?apr|base_?apr|yield_?rate)/i.test(`${key} ${label}`) &&
        max < dv * 1.5
      ) {
        const snapUnit = Math.max(step, dv >= 100 ? 25 : 5);
        max = Math.ceil((dv * 1.65) / snapUnit) * snapUnit;
      }
      const clampedDefault = kind === "toggle" ? (dv ? 1 : 0) : Math.min(Math.max(dv, min), max);
      if (kind !== "toggle") {
        step = normalizeAlignedStep(min, max, clampedDefault, step);
      }
      const rawTier = str(inp.tier);
      const tier: GenUiInputSpec["tier"] =
        rawTier === "core" || rawTier === "advanced" ? rawTier : undefined;
      return {
        key, label, kind, min, max, step,
        defaultValue: clampedDefault,
        unit: str(inp.unit).slice(0, 16) || undefined,
        ...(tier ? { tier } : {}),
      };
    });

  // Preserve <= 12 interactive sliders while NEVER causing `Unknown identifier` when a complex
  // multi-branch LLM spec emits 13–15 inputs (e.g. `holdDays`, `shockPct` at indices 12–13):
  // keep widget sweep vars (`xVar`/`rowVar`) inside the 12 interactive sliders and demote overflow
  // inputs to top-of-`computed` numeric constants.
  let inputs = allNormalizedInputs;
  let overflowComputedConstants: Array<{ key: string; formula: string; label?: string }> = [];
  if (allNormalizedInputs.length > 12) {
    const sweepVarKeys = new Set<string>();
    for (const w of raw.widgets) {
      if (!isRec(w)) continue;
      if (typeof w.xVar === "string" && w.xVar.trim()) sweepVarKeys.add(w.xVar.trim());
      if (typeof w.rowVar === "string" && w.rowVar.trim()) sweepVarKeys.add(w.rowVar.trim());
    }
    const mustKeepIndices = new Set<number>();
    allNormalizedInputs.forEach((inp, idx) => {
      if (sweepVarKeys.has(inp.key) && mustKeepIndices.size < 12) {
        mustKeepIndices.add(idx);
      }
    });
    const keptIndices = new Set<number>(mustKeepIndices);
    for (let idx = 0; idx < allNormalizedInputs.length && keptIndices.size < 12; idx += 1) {
      keptIndices.add(idx);
    }
    inputs = allNormalizedInputs.filter((_, idx) => keptIndices.has(idx));
    overflowComputedConstants = allNormalizedInputs
      .filter((_, idx) => !keptIndices.has(idx))
      .map((inp) => ({
        key: inp.key,
        formula: String(inp.defaultValue),
        label: inp.label,
      }));
  }

  const rawComputed = Array.isArray(raw.computed)
    ? raw.computed.filter(isRec).flatMap((c, idx) => {
        const formula = str(c.formula);
        return formula ? [{ key: sanitizeKey(c.key, `calc_${idx}`), formula: formula.slice(0, 500), label: str(c.label).slice(0, 60) || undefined }] : [];
      })
    : [];
  const rawComputedKeySet = new Set(rawComputed.map((c) => c.key));
  const mergedComputed = [
    ...overflowComputedConstants.filter((ov) => !rawComputedKeySet.has(ov.key)),
    ...rawComputed,
  ].slice(0, 60);
  const computed = mergedComputed.length > 0 ? mergedComputed : undefined;
  const widgets = raw.widgets.map(normalizeWidget).filter((w): w is GenUiWidgetSpec => w !== null).slice(0, 12);
  if (!widgets.length) return null;
  const seenStepIds = new Set<string>();
  const executionSteps = Array.isArray(raw.executionSteps)
    ? raw.executionSteps
        .map((step, idx) => normalizeExecutionStep(step, idx, seenStepIds))
        .filter((s): s is GenUiExecutionStepSpec => s !== null)
    : undefined;
  const seenEdgeIds = new Set<string>();
  const executionEdges = Array.isArray(raw.executionEdges)
    ? raw.executionEdges
        .map((edge, idx) => normalizeExecutionEdge(edge, idx, seenEdgeIds))
        .filter((e): e is GenUiExecutionEdgeSpec => e !== null)
    : undefined;
  const partialGraph = (Array.isArray(raw.executionSteps) && executionSteps?.length !== raw.executionSteps.length) ||
    (Array.isArray(raw.executionEdges) && executionEdges?.length !== raw.executionEdges.length) ||
    !completeGraph(executionSteps ?? [], executionEdges ?? []);
  const parsedAudit =
    raw.mathAudit !== undefined ? GenUiMathAuditSchema.safeParse(raw.mathAudit) : null;
  const parsedStrategySource =
    raw.strategySource !== undefined
      ? GenUiStrategySourceSchema.safeParse(raw.strategySource)
      : null;
  const evaluatedSpotPriceUsdRaw = optNum(raw.evaluatedSpotPriceUsd);
  const evaluatedSpotPriceUsd =
    evaluatedSpotPriceUsdRaw !== undefined && evaluatedSpotPriceUsdRaw > 0
      ? evaluatedSpotPriceUsdRaw
      : undefined;
  const specId = str(raw.specId).slice(0, 80) || undefined;
  const evaluatedSpotSymbol = str(raw.evaluatedSpotSymbol).slice(0, 20) || undefined;
  const rawEvalMint = str(raw.evaluatedSpotMint).trim();
  const evaluatedSpotMint =
    rawEvalMint.length >= 32 && rawEvalMint.length <= 48 ? rawEvalMint : undefined;
  const parsed = GenUiAppSpecSchema.safeParse({
    version: "1.0",
    badge: str(raw.badge, "Strategy Model").slice(0, 60),
    subtitle: str(raw.subtitle, "Interactive simulation powered by live pool telemetry").slice(0, 180),
    inputs,
    computed: computed?.length ? computed : undefined,
    widgets,
    walletExecution: raw.walletExecution,
    projectionOnly: partialGraph ? "coverage" : raw.strategySource && !parsedStrategySource?.success ? "legacy" : raw.projectionOnly,
    ...(!partialGraph && executionSteps?.length ? { executionSteps } : {}),
    ...(!partialGraph && executionEdges?.length ? { executionEdges } : {}),
    notes: str(raw.notes).slice(0, 300) || undefined,
    ...(specId ? { specId } : {}),
    swapTargetSymbol: str(raw.swapTargetSymbol).slice(0, 20) || undefined,
    swapTargetPoolAddress: str(raw.swapTargetPoolAddress).slice(0, 80) || undefined,
    ...(evaluatedSpotPriceUsd !== undefined ? { evaluatedSpotPriceUsd } : {}),
    ...(evaluatedSpotSymbol ? { evaluatedSpotSymbol } : {}),
    ...(evaluatedSpotMint ? { evaluatedSpotMint } : {}),
    ...(parsedAudit?.success ? { mathAudit: parsedAudit.data } : {}),
    ...(parsedStrategySource?.success ? { strategySource: parsedStrategySource.data } : {}),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Single Source of Truth (SSOT) resolver coupling a GenUI spec's target asset
 * `(symbol, mint, priceUsd)` with the matching `SolanaPool`.
 * Prevents Dual-Source-of-Truth bugs such as displaying `SOL $0.1172` when
 * `activePool` is `SOL/USDC` while the open GenUI tab was evaluated for `WIF`.
 */
export function resolveSpecCoupledPool(
  spec: GenUiAppSpec | null | undefined,
  fallbackPool: SolanaPool | null,
  allPools?: ReadonlyArray<SolanaPool>,
): {
  pool: SolanaPool | null;
  symbol: string;
  mint: string | null;
  priceUsd: number | null;
  poolMatchedTarget: boolean;
} {
  const evalPrice =
    typeof spec?.evaluatedSpotPriceUsd === "number" &&
    Number.isFinite(spec.evaluatedSpotPriceUsd) &&
    spec.evaluatedSpotPriceUsd > 0
      ? spec.evaluatedSpotPriceUsd
      : null;
  const evalSymbol = spec?.evaluatedSpotSymbol?.trim() || "";
  const evalMint = spec?.evaluatedSpotMint?.trim() || "";
  const targetPoolAddr = spec?.swapTargetPoolAddress?.trim() || "";
  const swapSym = spec?.swapTargetSymbol?.trim() || "";
  const isStableSwapTarget = USD_PEGGED_SYMBOLS.has(swapSym.toUpperCase());

  // Explicit evaluatedSpotSymbol/Mint stamped at materialize time is authoritative;
  // otherwise use non-stable swapTargetSymbol when present.
  const desiredSymbol = evalSymbol || (!isStableSwapTarget ? swapSym : "");
  const desiredNorm = normalizeSpotAssetSymbol(desiredSymbol);

  const replay = spec?.widgets?.find(w => w.type === "historical-backtest");
  if (replay?.market) {
    const market = replay.market;
    const exact = [fallbackPool, ...(allPools ?? [])].find(
      (p): p is SolanaPool => !!p && sameReplayMarket(market, p),
    );
    return {
      pool: exact ? { ...exact, priceUsd: evalPrice ?? exact.priceUsd } : null,
      symbol: market.baseSymbol, mint: market.baseMint,
      priceUsd: evalPrice ?? exact?.priceUsd ?? null, poolMatchedTarget: !!exact,
    };
  }

  // A captured mint and venue are constraints. Matching just a ticker can
  // attach another pool's fees, TVL and swap destination to this spot price.
  const candidates = [fallbackPool, ...(allPools ?? [])].filter((p): p is SolanaPool =>
    !!p && (!spec?.strategySource || matchesCapturedMarket(spec, p)) &&
    (!evalMint || p.baseMint === evalMint) && (!targetPoolAddr || p.address === targetPoolAddr) &&
    (!desiredNorm || normalizeSpotAssetSymbol(p.baseSymbol) === desiredNorm));
  const ambiguous = !!desiredNorm && !evalMint && new Set(candidates.map(p => p.baseMint)).size > 1;
  const matched = ambiguous ? null : candidates[0];
  if (matched) {
    const resolvedPrice =
      evalPrice ??
      (Number.isFinite(matched.priceUsd) && matched.priceUsd > 0 ? matched.priceUsd : null);
    const coupledPool =
      resolvedPrice !== null && resolvedPrice > 0 && resolvedPrice !== matched.priceUsd
        ? { ...matched, priceUsd: resolvedPrice }
        : matched;
    return {
      pool: coupledPool,
      symbol: coupledPool.baseSymbol,
      mint: coupledPool.baseMint || null,
      priceUsd: resolvedPrice,
      poolMatchedTarget: true,
    };
  }

  if (desiredSymbol || evalMint || targetPoolAddr) {
    return {
      pool: null, symbol: desiredSymbol, mint: evalMint || null, priceUsd: evalPrice,
      poolMatchedTarget: false,
    };
  }

  const fallbackPrice =
    evalPrice ??
    (fallbackPool && Number.isFinite(fallbackPool.priceUsd) && fallbackPool.priceUsd > 0
      ? fallbackPool.priceUsd
      : null);
  const finalPool =
    fallbackPool && fallbackPrice !== null && fallbackPrice > 0 && fallbackPrice !== fallbackPool.priceUsd
      ? { ...fallbackPool, priceUsd: fallbackPrice }
      : fallbackPool;
  return {
    pool: finalPool,
    symbol: finalPool?.baseSymbol || "SOL",
    mint: finalPool?.baseMint || null,
    priceUsd: fallbackPrice,
    poolMatchedTarget: Boolean(finalPool),
  };
}

// 3. Live Market Context, Formatter & Full Evaluator

export interface GenUiMarketExtras {
  sigmaAnnual?: number;
  high30d?: number;
  low30d?: number;
}

export function buildGenUiMarketContext(pool: SolanaPool | null, extras?: GenUiMarketExtras): Record<string, number> {
  const spotPrice = pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0 ? pool.priceUsd : 0;
  const tvl = pool && Number.isFinite(pool.reserveUsd) && pool.reserveUsd >= 0 ? pool.reserveUsd : 0;
  const vol24h = pool?.volume24hUsd;
  const feeBps = pool && effectiveFeeBps(pool);
  const baseApr = pool?.estimatedBaseApr;
  const change24h = pool?.priceChange24h;
  const fdv = pool?.fdvUsd;
  const { sigmaAnnual, high30d, low30d } = extras ?? {};
  return {
    spotPrice, price: spotPrice, tvl, reserveUsd: tvl,
    ...(vol24h != null && Number.isFinite(vol24h) && vol24h >= 0 ? { vol24h, volume24hUsd: vol24h } : {}),
    ...(change24h != null && Number.isFinite(change24h) ? { change24h } : {}),
    ...(feeBps != null && Number.isFinite(feeBps) && feeBps >= 0 ? { feeBps, feeRate: feeBps / 10_000 } : {}),
    ...(baseApr != null && Number.isFinite(baseApr) && baseApr >= 0 && feeBps != null && vol24h != null ? { baseApr } : {}),
    ...(fdv != null && Number.isFinite(fdv) && fdv >= 0 ? { fdv } : {}),
    ...(pool?.marketCapUsd != null && Number.isFinite(pool.marketCapUsd) ? { marketCap: pool.marketCapUsd } : {}),
    ...(sigmaAnnual != null && Number.isFinite(sigmaAnnual) && sigmaAnnual >= 0 ? { sigmaAnnual } : {}),
    ...(high30d != null && Number.isFinite(high30d) && high30d > 0 ? { high30d } : {}),
    ...(low30d != null && Number.isFinite(low30d) && low30d > 0 ? { low30d } : {}),
    usdToVnd: 25_400,
  };
}

function isRatioOrHealthFactorMetric(label: string, formula?: string): boolean {
  const text = `${label} ${formula ?? ""}`;
  return (
    /\b(health\s*factor|healthfactor|hf|sharpe|sortino|r:r)\b|hệ\s*số\s*sức\s*khỏe/i.test(text) &&
    !/ltv|pct|%/i.test(formula ?? "")
  );
}

export function formatGenUiValue(
  value: number,
  format: GenUiValueFormat,
  options?: { fixedDecimals?: number },
): string {
  const raw = finite(value);
  const absRaw = Math.abs(raw);
  const zeroThreshold =
    format === "usd" || format === "usd_signed"
      ? 0.005
      : format === "pct" || format === "pct_signed"
        ? 0.05
        : format === "vnd"
          ? 0.5
          : 1e-9;
  const v = absRaw < zeroThreshold ? 0 : raw;
  const abs = Math.abs(v);
  const neg = v < 0 ? "-" : "";
  const signed = v > 0 ? "+" : v < 0 ? "-" : "";
  const fixedDec = options?.fixedDecimals;
  switch (format) {
    case "usd":
    case "usd_signed": {
      const s = format === "usd_signed" ? signed : neg;
      if (abs >= 1e9) return `${s}$${(abs / 1e9).toFixed(2)}B`;
      if (abs >= 1e6) return `${s}$${(abs / 1e6).toFixed(2)}M`;
      const minFrac =
        fixedDec !== undefined
          ? fixedDec
          : Math.abs(abs - Math.round(abs)) < 0.005
            ? 0
            : 2;
      const maxFrac = fixedDec !== undefined ? fixedDec : 2;
      return `${s}$${abs.toLocaleString("en-US", {
        minimumFractionDigits: minFrac,
        maximumFractionDigits: maxFrac,
      })}`;
    }
    case "pct":
      return `${v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
    case "pct_signed":
      return `${v > 0 ? "+" : ""}${v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
    case "price":
      if (abs === 0) return "$0.00";
      if (abs >= 1) return `${neg}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      if (abs >= 0.01) return `${neg}$${abs.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
      if (abs >= 0.0001) return `${neg}$${abs.toLocaleString("en-US", { minimumFractionDigits: 6, maximumFractionDigits: 6 })}`;
      return `${neg}$${abs.toExponential(2)}`;
    case "days":
      return `${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 1 })}d`;
    case "vnd":
      if (abs >= 1e9) return `${neg}${(abs / 1e9).toFixed(2)}B ₫`;
      if (abs >= 1e6) return `${neg}${(abs / 1e6).toFixed(1)}M ₫`;
      return `${neg}${Math.round(abs).toLocaleString("en-US")} ₫`;
    default:
      if (abs >= 1e9) return `${neg}${(abs / 1e9).toFixed(2)}B`;
      if (abs >= 1e6) return `${neg}${(abs / 1e6).toFixed(2)}M`;
      return v.toLocaleString("en-US", {
        minimumFractionDigits: fixedDec !== undefined ? fixedDec : 0,
        maximumFractionDigits: fixedDec !== undefined ? fixedDec : 2,
      });
  }
}

export interface EvaluatedKpiItem {
  label: string; value: number; formatted: string; format: GenUiValueFormat; tone: GenUiTone; subtitle?: string;
}
export interface EvaluatedKpiGridWidget { type: "kpi-grid"; title?: string; items: EvaluatedKpiItem[]; }
export interface EvaluatedAlertWidget {
  type: "alert"; active: boolean; severity: "danger" | "warning" | "ok" | "info";
  title: string; message: string; metricValue?: number; metricFormatted?: string;
}
export interface EvaluatedGaugeWidget {
  type: "gauge"; label: string; value: number; formatted: string; format: GenUiValueFormat;
  min: number; max: number; pct: number; tone: GenUiTone;
  warnAt?: number; dangerAt?: number; invertDanger?: boolean; caption?: string;
}
export interface EvaluatedScenarioTableWidget {
  type: "scenario-table"; title: string; rowVar: string; rowLabel: string;
  columns: Array<{ label: string; format: GenUiValueFormat; highlightNegative?: boolean }>;
  rows: Array<{
    rowValue: number; rowLabelFormatted: string;
    cells: Array<{ value: number; formatted: string; format: GenUiValueFormat; isNegativeHighlight: boolean }>;
  }>;
}
export interface EvaluatedChartWidget {
  type: "chart"; title: string; chartType: "area" | "line" | "bar"; xVar: string; xLabel?: string;
  xFormat: GenUiValueFormat; yFormat: GenUiValueFormat; xMin: number; xMax: number;
  referenceX?: number; referenceXLabel?: string;
  secondaryReferenceX?: number; secondaryReferenceXLabel?: string; secondaryReferenceColor?: string;
  zeroLine: boolean;
  series: Array<{ key: string; label: string; color: GenUiColor }>;
  points: Array<{ x: number; xFormatted: string; [seriesKey: string]: number | string }>;
}
export interface EvaluatedBreakdownWidget {
  type: "breakdown"; title: string; totalAbs: number;
  items: Array<{ label: string; value: number; formatted: string; format: GenUiValueFormat; sharePct: number; color: GenUiColor }>;
}
export interface EvaluatedStrategyCardOption {
  id: string;
  tier: "safe" | "balanced" | "yield";
  name: string;
  tagline: string;
  poolsSummary: string;
  lpWeightPct: number;
  goldWeightPct: number;
  usdcWeightPct: number;
  expectedYieldUsd: number;
  expectedYieldFormatted: string;
  effectiveAprPct: number;
  effectiveAprFormatted: string;
  crashLossUsd: number;
  crashLossFormatted: string;
  withinBudget: boolean;
  swapAmountUsd: number;
  targetPoolAddress?: string;
}
export interface EvaluatedStrategyCardsWidget {
  type: "strategy-cards";
  title: string;
  crashShockPct?: number;
  options: EvaluatedStrategyCardOption[];
}
export interface EvaluatedHoldingsAuditWidget {
  type: "holdings-audit";
  title: string;
  walletLabel?: string;
  balance?: z.infer<typeof BalanceReading>;
  items: Array<{
    symbol: string;
    mint?: string;
    valueUsd: number;
    valueFormatted: string;
    weightPct: number;
    bucket: "risky" | "gold" | "stable";
    tokenProgram: "native-sol" | "spl-token" | "token-2022";
    exitSlippagePct: number | null;
    riskLevel: "danger" | "warning" | "ok";
    flags: string[];
  }>;
}
export type EvaluatedGenUiWidget =
  | EvaluatedKpiGridWidget | EvaluatedAlertWidget | EvaluatedGaugeWidget
  | EvaluatedScenarioTableWidget | EvaluatedChartWidget | EvaluatedBreakdownWidget
  | EvaluatedHistoricalBacktestWidget | EvaluatedStrategyCardsWidget | EvaluatedHoldingsAuditWidget;

export interface EvaluatedExecutionStep {
  id: string;
  protocol: GenUiExecutionStepProtocol;
  action: GenUiExecutionStepAction;
  title: string;
  subtitle?: string;
  inputSymbol: string;
  outputSymbol: string;
  amountUsd: number;
  rangeLowPct?: number;
  rangeHighPct?: number;
  active: boolean;
  feedsLpStepId?: string;
  fundedByPriorSell?: boolean;
  fundingSource?: GenUiExecutionStepFundingSource;
  dependsOnStepId?: string;
  dependsOnStepIds?: string[];
  branchGroup?: string;
  loopIterations?: number;
  tokenAmountUi?: number;
  tokenAmountUnit?: string;
  collateralAmountUsd?: number;
  collateralSymbol?: string;
  secondaryInputSymbol?: string;
  secondaryInputMint?: string;
  inputMint?: string;
  outputMint?: string;
  poolAddress?: string;
  deepLinkUrl?: string;
  slippageBps?: number;
}

export interface EvaluatedExecutionEdge {
  id: string;
  from: string;
  to: string;
  kind: GenUiExecutionEdgeKind;
  label?: string;
  amountUsd?: number;
  sharePct?: number;
  conditionLabel?: string;
}

export interface EvaluatedGenUiApp {
  values: Record<string, number>;
  scope: Record<string, number>;
  computed: Record<string, number>;
  widgets: EvaluatedGenUiWidget[];
  executionSteps: EvaluatedExecutionStep[];
  executionEdges: EvaluatedExecutionEdge[];
  summaryKpis: EvaluatedKpiItem[];
  primaryPill: { label: string; value: string; tone: GenUiTone } | null;
  activeDangerCount: number;
  formulaErrors: string[];
  domainWarnings: string[];
}

function resolveTone(val: number, fmt: GenUiValueFormat, posWhen?: "gt0" | "lt0" | "neutral", toneVal?: number): GenUiTone {
  if (toneVal !== undefined) return toneVal > 0 ? "positive" : toneVal < 0 ? "negative" : "neutral";
  if (posWhen === "gt0") return val > 0 ? "positive" : val < 0 ? "negative" : "neutral";
  if (posWhen === "lt0") return val < 0 ? "positive" : val > 0 ? "negative" : "neutral";
  if (posWhen === "neutral") return "neutral";
  return fmt === "usd_signed" || fmt === "pct_signed" ? (val > 0 ? "positive" : val < 0 ? "negative" : "neutral") : "neutral";
}

function runComputed(
  base: Record<string, number>,
  list: GenUiComputedVar[] | undefined,
  errs: Set<string>,
  skipKey?: string,
  domainWarns?: Set<string>,
  strict = false,
) {
  const scope: Record<string, number> = { ...base };
  const computed: Record<string, number> = {};
  for (const c of list ?? []) {
    if (skipKey && c.key === skipKey) {
      computed[c.key] = scope[c.key] ?? 0;
      continue;
    }
    const r = evaluateSafeFormula(c.formula, scope, { strict });
    if (!r.ok && r.error) errs.add(`computed.${c.key}: ${r.error}`);
    if (domainWarns && r.domainWarnings?.length) {
      for (const w of r.domainWarnings) {
        if (domainWarns.size < 8) domainWarns.add(`computed.${c.key}: ${w}`);
      }
    }
    scope[c.key] = r.value;
    computed[c.key] = r.value;
  }
  return { scope, computed };
}

/** Stress the same dependency graph as a scenario row, without rendering widgets.
 * Pass normalized values from evaluateGenUiApp. Do not turn domain errors into thresholds. */
export function evaluateShockScope(
  spec: GenUiAppSpec, values: Record<string, number>, market: Record<string, number>, shockPct: number,
) {
  if (!Number.isFinite(shockPct) || shockPct < -95 || shockPct > 100) return null;
  const errors = new Set<string>();
  const { scope } = runComputed({ ...market, ...values, shockPct }, spec.computed, errors, "shockPct", errors, true);
  return errors.size ? null : scope;
}

export function evaluateGenUiApp(
  spec: GenUiAppSpec,
  userValues: Record<string, number> | undefined,
  marketCtx: Record<string, number>,
): EvaluatedGenUiApp {
  const values: Record<string, number> = {};
  for (const inp of spec.inputs) {
    const raw = userValues?.[inp.key];
    const v = raw !== undefined && Number.isFinite(raw) ? raw : inp.defaultValue;
    values[inp.key] = inp.kind === "toggle" ? (v ? 1 : 0) : Math.min(Math.max(v, inp.min), inp.max);
  }
  const baseScope: Record<string, number> = { ...marketCtx, ...values };
  const errs = new Set<string>();
  const domainWarns = new Set<string>();
  const ev = (tag: string, expr: string, sc: Record<string, number>): number => {
    const r = evaluateSafeFormula(expr, sc);
    if (!r.ok && r.error) errs.add(`${tag}: ${r.error}`);
    if (r.domainWarnings?.length) {
      for (const w of r.domainWarnings) {
        if (domainWarns.size < 8) domainWarns.add(`${tag}: ${w}`);
      }
    }
    return r.value;
  };
  const { scope, computed } = runComputed(baseScope, spec.computed, errs, undefined, domainWarns);
  const replayIssue = replayBindingIssue(spec);
  const widgets: EvaluatedGenUiWidget[] = [];
  const allKpis: EvaluatedKpiItem[] = [];
  let activeDangerCount = 0;
  let firstDanger: EvaluatedAlertWidget | null = null;

  const interpolateLabel = (text: string): string => {
    if (!text.includes("{{")) return text;
    return text.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (full, key: string) => {
      const val = scope[key];
      if (typeof val !== "number" || !Number.isFinite(val)) return full;
      return Math.abs(val - Math.round(val)) < 0.005
        ? String(Math.round(val))
        : Number(val.toFixed(2)).toString();
    });
  };
  const interpolateOptLabel = (text: string | undefined): string | undefined =>
    text !== undefined ? interpolateLabel(text) : undefined;

  for (const w of spec.widgets) {
    if (w.type === "kpi-grid") {
      const items = w.items.map((it) => {
        const label = interpolateLabel(it.label);
        const value = ev(`kpi.${label}`, it.formula, scope);
        const tv = it.toneFormula ? ev(`kpi.${label}.tone`, it.toneFormula, scope) : undefined;
        const fmtOpts =
          it.format === "number" && isRatioOrHealthFactorMetric(label, it.formula)
            ? { fixedDecimals: 2 }
            : undefined;
        return {
          label, value, formatted: formatGenUiValue(value, it.format, fmtOpts),
          format: it.format, tone: resolveTone(value, it.format, it.positiveWhen, tv), subtitle: interpolateOptLabel(it.subtitle),
        };
      });
      allKpis.push(...items);
      widgets.push({ type: "kpi-grid", title: interpolateOptLabel(w.title), items });
    } else if (w.type === "alert") {
      const active = ev(`alert.${w.title}`, w.conditionFormula, scope) !== 0;
      const metricValue = w.metricFormula ? ev(`alert.${w.title}.metric`, w.metricFormula, scope) : undefined;
      const alertFmt = w.metricFormat ?? "number";
      const alertFmtOpts =
        alertFmt === "number" && isRatioOrHealthFactorMetric(w.title, w.metricFormula)
          ? { fixedDecimals: 2 }
          : undefined;
      const item: EvaluatedAlertWidget = {
        type: "alert", active, severity: w.severity, title: interpolateLabel(w.title), message: interpolateLabel(w.message), metricValue,
        metricFormatted: metricValue !== undefined ? formatGenUiValue(metricValue, alertFmt, alertFmtOpts) : undefined,
      };
      if (active && w.severity === "danger") { activeDangerCount++; firstDanger ??= item; }
      widgets.push(item);
    } else if (w.type === "gauge") {
      const value = ev(`gauge.${w.label}`, w.valueFormula, scope);
      const pct = Math.min(Math.max(((value - w.min) / (w.max > w.min ? w.max - w.min : 1)) * 100, 0), 100);
      let tone: GenUiTone = "info";
      if (w.warnAt !== undefined || w.dangerAt !== undefined) {
        tone = w.invertDanger
          ? (w.dangerAt !== undefined && value <= w.dangerAt ? "negative" : w.warnAt !== undefined && value <= w.warnAt ? "warning" : "positive")
          : (w.dangerAt !== undefined && value >= w.dangerAt ? "negative" : w.warnAt !== undefined && value >= w.warnAt ? "warning" : "positive");
      }
      widgets.push({
        type: "gauge", label: interpolateLabel(w.label), value, formatted: formatGenUiValue(value, w.format), format: w.format,
        min: w.min, max: w.max, pct, tone, warnAt: w.warnAt, dangerAt: w.dangerAt, invertDanger: w.invertDanger, caption: interpolateOptLabel(w.caption),
      });
    } else if (w.type === "scenario-table") {
      const rowFmt = w.rowLabelFormat ?? "number";
      const rawRows = w.rowValues.map((rowValue) => {
        const { scope: rs } = runComputed({ ...baseScope, [w.rowVar]: rowValue }, spec.computed, errs, w.rowVar);
        return {
          rowValue,
          rowLabelFormatted: formatGenUiValue(rowValue, rowFmt),
          rawCells: w.columns.map((c) => ev(`table.${w.title}.${c.label}`, c.formula, rs)),
        };
      });
      const colFixedDecimals = w.columns.map((c, colIdx): number | undefined => {
        const hasFractional = rawRows.some((r) => {
          const val = Math.abs(finite(r.rawCells[colIdx]));
          return val < 1e6 && Math.abs(val - Math.round(val)) >= 0.005;
        });
        if (c.format === "usd" || c.format === "usd_signed") {
          return hasFractional ? 2 : undefined;
        }
        if (c.format === "number") {
          return isRatioOrHealthFactorMetric(c.label, c.formula) || hasFractional ? 2 : undefined;
        }
        return undefined;
      });
      const rows = rawRows.map((r) => ({
        rowValue: r.rowValue,
        rowLabelFormatted: r.rowLabelFormatted,
        cells: w.columns.map((c, colIdx) => {
          const v = r.rawCells[colIdx];
          const fixedDecimals = colFixedDecimals[colIdx];
          return {
            value: v,
            formatted: formatGenUiValue(v, c.format, fixedDecimals !== undefined ? { fixedDecimals } : undefined),
            format: c.format,
            isNegativeHighlight: Boolean(c.highlightNegative && v < 0),
          };
        }),
      }));
      widgets.push({
        type: "scenario-table", title: interpolateLabel(w.title), rowVar: w.rowVar, rowLabel: interpolateLabel(w.rowLabel ?? w.rowVar),
        columns: w.columns.map((c) => ({ label: interpolateLabel(c.label), format: c.format, highlightNegative: c.highlightNegative })), rows,
      });
    } else if (w.type === "chart") {
      const xFormat = w.xFormat ?? "number", yFormat = w.yFormat ?? "number";
      let xMin = w.xMinFormula ? ev(`chart.${w.title}.xMin`, w.xMinFormula, scope) : (w.xMin ?? 0);
      let xMax = w.xMaxFormula ? ev(`chart.${w.title}.xMax`, w.xMaxFormula, scope) : (w.xMax ?? xMin + 100);
      if (xMin > xMax) [xMin, xMax] = [xMax, xMin];
      if (xMin === xMax) xMax = xMin + 1;
      const steps = Math.min(Math.max(Math.round(w.steps ?? 25), 2), 60);
      const series = w.series.map((s, idx) => ({ key: s.key, label: interpolateLabel(s.label), color: s.color ?? PALETTE[idx % PALETTE.length] }));
      const points = Array.from({ length: steps }, (_, idx) => {
        const x = finite(xMin + ((xMax - xMin) * idx) / (steps - 1));
        const { scope: ps } = runComputed({ ...baseScope, [w.xVar]: x }, spec.computed, errs, w.xVar);
        const pt: { x: number; xFormatted: string; [k: string]: number | string } = { x, xFormatted: formatGenUiValue(x, xFormat) };
        for (const s of w.series) pt[s.key] = ev(`chart.${w.title}.${s.key}`, s.formula, ps);
        return pt;
      });
      widgets.push({
        type: "chart", title: interpolateLabel(w.title), chartType: w.chartType, xVar: w.xVar, xLabel: interpolateOptLabel(w.xLabel),
        xFormat, yFormat, xMin, xMax, zeroLine: Boolean(w.zeroLine), series, points,
        referenceX: w.referenceXFormula ? ev(`chart.${w.title}.refX`, w.referenceXFormula, scope) : undefined,
        referenceXLabel: interpolateOptLabel(w.referenceXLabel),
        secondaryReferenceX: w.secondaryReferenceXFormula
          ? ev(`chart.${w.title}.refX2`, w.secondaryReferenceXFormula, scope)
          : undefined,
        secondaryReferenceXLabel: interpolateOptLabel(w.secondaryReferenceXLabel),
        secondaryReferenceColor: w.secondaryReferenceColor,
      });
    } else if (w.type === "breakdown") {
      const raw = w.items.map((it, idx) => {
        const label = interpolateLabel(it.label);
        return {
          label, value: ev(`breakdown.${w.title}.${label}`, it.formula, scope),
          format: it.format, color: it.color ?? PALETTE[idx % PALETTE.length],
        };
      });
      const totalAbs = raw.reduce((acc, it) => acc + Math.abs(it.value), 0);
      widgets.push({
        type: "breakdown", title: interpolateLabel(w.title), totalAbs,
        items: raw.map((it) => ({ ...it, formatted: formatGenUiValue(it.value, it.format), sharePct: totalAbs > 0 ? (Math.abs(it.value) / totalAbs) * 100 : 0 })),
      });
    } else if (w.type === "historical-backtest") {
      widgets.push(evaluateHistoricalBacktest(replayIssue ? { ...w, candles: [], source: replayIssue } : w, scope));
    } else if (w.type === "strategy-cards") {
      const options = w.options.map((o) => {
        const lpWeightPct = Math.min(100, Math.max(0, ev(`strategy.${o.id}.lp`, o.lpWeightFormula, scope)));
        const goldWeightPct = Math.min(100, Math.max(0, ev(`strategy.${o.id}.gold`, o.goldWeightFormula, scope)));
        const usdcWeightPct = Math.min(100, Math.max(0, ev(`strategy.${o.id}.usdc`, o.usdcWeightFormula, scope)));
        const expectedYieldUsd = ev(`strategy.${o.id}.yield`, o.expectedYieldUsdFormula, scope);
        const effectiveAprPct = ev(`strategy.${o.id}.apr`, o.effectiveAprFormula, scope);
        const crashLossUsd = ev(`strategy.${o.id}.loss`, o.crashLossUsdFormula, scope);
        const withinBudget = ev(`strategy.${o.id}.budget`, o.withinBudgetFormula, scope) !== 0;
        const swapAmountUsd = Math.max(0, ev(`strategy.${o.id}.swap`, o.swapAmountUsdFormula, scope));
        return {
          id: o.id,
          tier: o.tier,
          name: o.name,
          tagline: o.tagline,
          poolsSummary: o.poolsSummary,
          lpWeightPct,
          goldWeightPct,
          usdcWeightPct,
          expectedYieldUsd,
          expectedYieldFormatted: formatGenUiValue(expectedYieldUsd, "usd_signed"),
          effectiveAprPct,
          effectiveAprFormatted: formatGenUiValue(effectiveAprPct, "pct"),
          crashLossUsd,
          crashLossFormatted: formatGenUiValue(crashLossUsd, "usd_signed"),
          withinBudget,
          swapAmountUsd,
          targetPoolAddress: o.targetPoolAddress,
        };
      });
      const rawShockPct =
        typeof w.crashShockPct === "number" && Number.isFinite(w.crashShockPct)
          ? w.crashShockPct
          : typeof scope.shockPct === "number" &&
              Number.isFinite(scope.shockPct) &&
              scope.shockPct < 0
            ? scope.shockPct
            : undefined;
      const crashShockPct =
        rawShockPct !== undefined
          ? -Math.round(Math.min(95, Math.max(1, Math.abs(rawShockPct))))
          : undefined;
      widgets.push({
        type: "strategy-cards",
        title: w.title,
        ...(crashShockPct !== undefined ? { crashShockPct } : {}),
        options,
      });
    } else if (w.type === "holdings-audit") {
      widgets.push({
        type: "holdings-audit",
        title: w.title,
        walletLabel: w.walletLabel,
        balance: w.balance,
        items: w.items.map((it) => ({
          ...it,
          valueFormatted: formatGenUiValue(it.valueUsd, "usd"),
        })),
      });
    }
  }

  const conditionalTargetIds = new Set(
    (spec.executionEdges ?? [])
      .filter((e) => e.kind === "conditional")
      .map((e) => e.to),
  );
  const SHOCK_TRIGGER_CONDITION_RE =
    /\b(?:shockPct|simPrice|priceChange|dropPct|spotShock|priceShock|targetPrice|tpPrice|slPrice)\b/i;

  // A multi-leg what-if still needs its allocation graph for accounting.
  // Execution authorization is checked separately in executionIssue.
  const blockReplayActions = replayIssue && requiresLpReplay(spec);
  const executionSteps: EvaluatedExecutionStep[] = blockReplayActions ? [] : (spec.executionSteps ?? []).map(
    (step) => {
      const rawAmt = ev(`exec.${step.id}.amount`, step.amountFormula, scope);
      const amountUsd = Math.max(0, Math.round(rawAmt * 100) / 100);
      const tokenAmountUi = step.tokenAmountFormula
        ? Math.max(
            0,
            Math.round(ev(`exec.${step.id}.tokenAmount`, step.tokenAmountFormula, scope) * 10_000) /
              10_000,
          )
        : undefined;
      const collateralAmountUsd = step.collateralAmountFormula
        ? Math.max(
            0,
            Math.round(ev(`exec.${step.id}.collateralAmount`, step.collateralAmountFormula, scope) * 100) /
              100,
          )
        : undefined;
      const rangeLowPct = step.rangeLowFormula
        ? Math.round(Math.abs(ev(`exec.${step.id}.rangeLow`, step.rangeLowFormula, scope)) * 100) / 100
        : undefined;
      const rangeHighPct = step.rangeHighFormula
        ? Math.round(Math.abs(ev(`exec.${step.id}.rangeHigh`, step.rangeHighFormula, scope)) * 100) / 100
        : undefined;
      const isConditionalPriceTrigger =
        conditionalTargetIds.has(step.id) &&
        Boolean(step.conditionFormula) &&
        SHOCK_TRIGGER_CONDITION_RE.test(step.conditionFormula ?? "");
      const conditionPassed = step.conditionFormula
        ? isConditionalPriceTrigger
          ? true
          : ev(`exec.${step.id}.condition`, step.conditionFormula, scope) > 0
        : true;
      const active = conditionPassed && amountUsd >= 1;
      const evaluatedTitle = interpolateLabel(step.title);
      const evaluatedSubtitle = interpolateOptLabel(step.subtitle);
      return {
        id: step.id,
        protocol: step.protocol,
        action: step.action,
        title: evaluatedTitle,
        ...(evaluatedSubtitle ? { subtitle: evaluatedSubtitle } : {}),
        inputSymbol: step.inputSymbol,
        outputSymbol: step.outputSymbol,
        amountUsd,
        ...(rangeLowPct !== undefined ? { rangeLowPct } : {}),
        ...(rangeHighPct !== undefined ? { rangeHighPct } : {}),
        active,
        ...(step.feedsLpStepId ? { feedsLpStepId: step.feedsLpStepId } : {}),
        ...(step.fundedByPriorSell ? { fundedByPriorSell: true } : {}),
        ...(step.fundingSource ? { fundingSource: step.fundingSource } : {}),
        ...(step.dependsOnStepId ? { dependsOnStepId: step.dependsOnStepId } : {}),
        ...(step.dependsOnStepIds && step.dependsOnStepIds.length > 0
          ? { dependsOnStepIds: step.dependsOnStepIds }
          : {}),
        ...(step.branchGroup ? { branchGroup: step.branchGroup } : {}),
        ...(step.loopIterations !== undefined
          ? { loopIterations: step.loopIterations }
          : {}),
        ...(tokenAmountUi !== undefined ? { tokenAmountUi } : {}),
        ...(step.tokenAmountUnit ? { tokenAmountUnit: step.tokenAmountUnit } : {}),
        ...(collateralAmountUsd !== undefined ? { collateralAmountUsd } : {}),
        ...(step.collateralSymbol ? { collateralSymbol: step.collateralSymbol } : {}),
        ...(step.secondaryInputSymbol ? { secondaryInputSymbol: step.secondaryInputSymbol } : {}),
        ...(step.secondaryInputMint ? { secondaryInputMint: step.secondaryInputMint } : {}),
        ...(step.inputMint ? { inputMint: step.inputMint } : {}),
        ...(step.outputMint ? { outputMint: step.outputMint } : {}),
        ...(step.poolAddress ? { poolAddress: step.poolAddress } : {}),
        ...(step.deepLinkUrl ? { deepLinkUrl: step.deepLinkUrl } : {}),
        ...(step.slippageBps !== undefined ? { slippageBps: step.slippageBps } : {}),
      };
    },
  );

  const executionEdges: EvaluatedExecutionEdge[] = blockReplayActions ? [] : (spec.executionEdges ?? []).map(
    (edge, idx) => {
      const id = edge.id || `edge_${idx + 1}_${edge.from}_${edge.to}`.slice(0, 60);
      const amountUsd = edge.amountFormula
        ? Math.max(0, Math.round(ev(`edge.${id}.amount`, edge.amountFormula, scope) * 100) / 100)
        : undefined;
      const sharePct = edge.sharePctFormula
        ? Math.min(
            100,
            Math.max(
              0,
              Math.round(ev(`edge.${id}.sharePct`, edge.sharePctFormula, scope) * 10) / 10,
            ),
          )
        : undefined;
      const label = interpolateOptLabel(edge.label);
      const conditionLabel = interpolateOptLabel(edge.conditionLabel);
      return {
        id,
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        ...(label ? { label } : {}),
        ...(amountUsd !== undefined ? { amountUsd } : {}),
        ...(sharePct !== undefined ? { sharePct } : {}),
        ...(conditionLabel ? { conditionLabel } : {}),
      };
    },
  );

  const summaryKpis = allKpis.slice(0, 3);
  const primaryPill = firstDanger
    ? { label: firstDanger.title, value: firstDanger.metricFormatted ?? "DANGER", tone: "negative" as GenUiTone }
    : summaryKpis[0]
      ? { label: summaryKpis[0].label, value: summaryKpis[0].formatted, tone: summaryKpis[0].tone }
      : null;

  return {
    values,
    scope,
    computed,
    widgets,
    executionSteps,
    executionEdges,
    summaryKpis,
    primaryPill,
    activeDangerCount,
    formulaErrors: Array.from(errs),
    domainWarnings: Array.from(domainWarns),
  };
}

// 4. Built-in Fallback Micro-App Specs

export function buildLeverageLpCashflowFallbackSpec(
  pool: SolanaPool | null,
  isVi = false,
): GenUiAppSpec {
  if (!pool || !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0 ||
      buildGenUiMarketContext(pool).baseApr == null) {
    const title = isVi ? "Thiếu dữ liệu LP" : "LP inputs unavailable";
    const message = isVi ? "Cần giá, thanh khoản, khối lượng và phí của pool để mô phỏng."
      : "Pool price, liquidity, volume and fees are needed for this simulation.";
    return { version: "1.0", badge: title, subtitle: message, inputs: [], widgets: [
      { type: "alert", title, message, severity: "warning", conditionFormula: "1" },
    ] };
  }
  const baseSym = pool.baseSymbol;
  const quoteSym = pool.quoteSymbol;
  const collateralSym = baseSym.toUpperCase() === "USDC" ? "SOL" : baseSym;
  const pair = `${baseSym}/${quoteSym}`;
  return {
    version: "1.0",
    badge: isVi ? "LP Đòn Bẩy & Vay Kamino" : "Leveraged CLMM LP & Kamino",
    subtitle: isVi
      ? `Mô phỏng dòng tiền CLMM V3 ${pair}, lãi vay Kamino, Health Factor & giá thanh lý`
      : `${pair} exact V3 CLMM carry, borrow interest, Health Factor & liquidation simulator`,
    inputs: [
      { key: "equityUsd", label: isVi ? "Vốn tự có ($)" : "Own Equity", kind: "slider", min: 500, max: 100_000, step: 500, defaultValue: 5_000, unit: "$" },
      { key: "leverage", label: isVi ? "Đòn bẩy" : "Leverage", kind: "slider", min: 1, max: 5, step: 0.25, defaultValue: 2, unit: "x" },
      { key: "rangePct", label: isVi ? "Biên khung LP (±%)" : "CLMM Range ±%", kind: "slider", min: 5, max: 60, step: 1, defaultValue: 20, unit: "%" },
      { key: "borrowAprPct", label: isVi ? "Lãi suất vay APR" : "Borrow APR", kind: "slider", min: 0, max: 40, step: 0.5, defaultValue: 9.5, unit: "%" },
      { key: "priceMovePct", label: isVi ? "Biến động giá (%)" : "Price Shock", kind: "slider", min: -60, max: 100, step: 1, defaultValue: 0, unit: "%" },
      { key: "holdDays", label: isVi ? "Kỳ hạn mô phỏng" : "Horizon", kind: "slider", min: 7, max: 180, step: 1, defaultValue: 30, unit: isVi ? "ngày" : "d" },
    ],
    computed: [
      { key: "totalPositionUsd", formula: "equityUsd * leverage" },
      { key: "debtUsd", formula: "max(totalPositionUsd - equityUsd, 0)" },
      { key: "priceRatio", formula: "max(1 + priceMovePct / 100, 0.05)" },
      { key: "simPrice", formula: "spotPrice * priceRatio" },
      // Exact Uniswap V3 / Orca CLMM piecewise valuation over [pa, pb]
      { key: "pa", formula: "spotPrice * max(1 - rangePct / 100, 0.05)" },
      { key: "pb", formula: "spotPrice * (1 + rangePct / 100)" },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      { key: "unitVal0", formula: "max((sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb)), 0.000001)" },
      { key: "liqL", formula: "safeDiv(totalPositionUsd, unitVal0)" },
      { key: "lpAssetValueUsd", formula: "if(simPrice <= pa, liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, liqL * (sqrtPb - sqrtPa), liqL * (2 * sqrt(max(simPrice, 0.000001)) - sqrtPa - safeDiv(simPrice, sqrtPb))))" },
      { key: "rawConc", formula: "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(spotPrice, max(pb, 0.000001))), 0.04))" },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      { key: "refBaseApr", formula: "baseApr" },
      { key: "anchoredBaseApr", formula: "if(refBaseApr <= 200, refBaseApr, 200 + safeDiv(40 * (refBaseApr - 200), 40 + (refBaseApr - 200)))" },
      { key: "inRangeFlag", formula: "if(simPrice > pa, if(simPrice < pb, 1, 0), 0)" },
      { key: "effectiveFeeApr", formula: "safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)) * if(inRangeFlag > 0, 1, 0)" },
      { key: "grossFeesUsd", formula: "totalPositionUsd * (effectiveFeeApr / 100) * (holdDays / 365)" },
      { key: "borrowCostUsd", formula: "debtUsd * (borrowAprPct / 100) * (holdDays / 365)" },
      { key: "totalDebtUsd", formula: "debtUsd + borrowCostUsd" },
      // Strict Kamino/DeFi collateral LTV & Health Factor (NEVER pad collateral with unearned future fees!)
      { key: "ltvPct", formula: "clamp(pct(totalDebtUsd, max(lpAssetValueUsd, 1)), 0, 150)" },
      { key: "healthFactor", formula: "if(totalDebtUsd > 0.01, safeDiv(lpAssetValueUsd * 0.80, totalDebtUsd), 99)" },
      // Exact piecewise V3 CLMM liquidation price: handles below-range (P <= pa), in-range [pa, pb], and underwater-everywhere (reqCollatUsd >= lpValAtPb)
      { key: "reqCollatUsd", formula: "safeDiv(totalDebtUsd, 0.80)" },
      { key: "baseAtPa", formula: "max(liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)), 0.000001)" },
      { key: "lpValAtPa", formula: "baseAtPa * pa" },
      { key: "lpValAtPb", formula: "liqL * (sqrtPb - sqrtPa)" },
      { key: "isUnderwaterAtAllPrices", formula: "if(totalDebtUsd > 0.01 && reqCollatUsd >= lpValAtPb, 1, 0)" },
      { key: "sqrtLiqInRange", formula: "sqrtPb - sqrt(max(pb - sqrtPb * (sqrtPa + safeDiv(reqCollatUsd, max(liqL, 0.000001))), 0))" },
      { key: "liquidationPrice", formula: "if(totalDebtUsd > 0.01, if(isUnderwaterAtAllPrices > 0, max(pb, spotPrice * 10), if(reqCollatUsd <= lpValAtPa, safeDiv(reqCollatUsd, baseAtPa), sqrtLiqInRange * sqrtLiqInRange)), 0)" },
      { key: "netEquityUsd", formula: "max(lpAssetValueUsd + grossFeesUsd - totalDebtUsd, 0)" },
      { key: "netPnlUsd", formula: "netEquityUsd - equityUsd" },
      { key: "netRoiPct", formula: "pct(netPnlUsd, equityUsd)" },
      { key: "monthlyCashflowUsd", formula: "(grossFeesUsd - borrowCostUsd) * safeDiv(30, holdDays)" },
      { key: "monthlyCashflowVnd", formula: "monthlyCashflowUsd * usdToVnd" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: isVi ? "Dự phóng Dòng tiền, Health Factor & Vốn ròng" : "Projected Carry, Health Factor & Equity",
        items: [
          { label: isVi ? "PnL ròng" : "Net PnL", formula: "netPnlUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: "Health Factor", formula: "healthFactor", format: "number", positiveWhen: "gt0" },
          { label: isVi ? "Giá thanh lý" : "Liq. Price", formula: "liquidationPrice", format: "price", positiveWhen: "neutral" },
          { label: isVi ? "Dòng tiền / tháng" : "Monthly Carry", formula: "monthlyCashflowUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: isVi ? "APR hiệu dụng" : "Effective APR", formula: "effectiveFeeApr", format: "pct", positiveWhen: "gt0" },
          { label: isVi ? "Vốn ròng" : "Net Equity", formula: "netEquityUsd", format: "usd", positiveWhen: "gt0" },
        ],
      },
      {
        type: "alert",
        conditionFormula: "isUnderwaterAtAllPrices > 0 || reqCollatUsd >= lpValAtPb || healthFactor < 1.25 || ltvPct >= 80 || netEquityUsd <= 0",
        severity: "danger",
        title: isVi ? "Cảnh báo thanh lý (HF < 1.0)" : "Liquidation Alert (HF < 1.0)",
        message: isVi
          ? "Health Factor tài sản thế chấp đã giảm dưới 1.0 (LTV >= 80%) ở kịch bản này — vị thế sẽ bị thanh lý."
          : "Collateral Health Factor dropped below 1.0 (LTV >= 80%) under this shock — position gets liquidated.",
        metricFormula: "healthFactor",
        metricFormat: "number",
      },
      {
        type: "alert",
        conditionFormula: "borrowCostUsd > grossFeesUsd",
        severity: "warning",
        title: isVi ? "Chênh lệch phí âm" : "Negative Fee Carry",
        message: isVi
          ? "Chi phí lãi vay tích lũy vượt quá doanh thu phí LP."
          : "Accrued borrow interest exceeds LP fee revenue.",
        metricFormula: "grossFeesUsd - borrowCostUsd",
        metricFormat: "usd_signed",
      },
      {
        type: "gauge",
        label: isVi ? "Tỷ lệ vay LTV thế chấp (Ngưỡng thanh lý 80%)" : "Collateral LTV Ratio (80% Liq. Threshold)",
        valueFormula: "ltvPct",
        min: 0,
        max: 100,
        warnAt: 65,
        dangerAt: 80,
        format: "pct",
        caption: isVi
          ? "Tính chặt trên tài sản thế chấp CLMM hiện hành (không cộng phí chưa thu)"
          : "Computed strictly against live CLMM collateral (excluding uncollected fees)",
      },
      {
        type: "chart",
        title: isVi ? "PnL ròng & Dòng tiền phí theo cú sốc giá" : "Net PnL & Carry vs Price Shock",
        chartType: "area",
        xVar: "priceMovePct",
        xMin: -55,
        xMax: 80,
        steps: 28,
        xLabel: isVi ? "Biến động giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "priceMovePct",
        referenceXLabel: isVi ? "Mức sốc" : "Shock",
        zeroLine: true,
        series: [
          { key: "netPnl", label: isVi ? "PnL ròng" : "Net PnL", formula: "netPnlUsd", color: "sky" },
          { key: "netCarry", label: isVi ? "Chênh lệch phí" : "Fee Carry", formula: "grossFeesUsd - borrowCostUsd", color: "emerald" },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? "Ma trận sốc giá & Thanh lý" : "Price Shock & Liquidation Matrix",
        rowVar: "priceMovePct",
        rowValues: [-50, -30, -15, 0, 20, 50],
        rowLabel: isVi ? "Mức sốc" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          { label: isVi ? "Giá" : "Price", formula: "simPrice", format: "price" },
          { label: "Health Factor", formula: "healthFactor", format: "number" },
          { label: "LTV", formula: "ltvPct", format: "pct" },
          { label: isVi ? "PnL ròng" : "Net PnL", formula: "netPnlUsd", format: "usd_signed", highlightNegative: true },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Cấu trúc vốn vị thế (100%)" : "Position Capital Structure (100%)",
        items: [
          { label: isVi ? "Vốn tự có" : "Own Equity", formula: "equityUsd", format: "usd", color: "sky" },
          { label: isVi ? "Nợ vay Kamino" : "Borrowed Debt", formula: "debtUsd", format: "usd", color: "amber" },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_acquire_collateral",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Mua tài sản thế chấp ${collateralSym} qua Jupiter v6`
          : `Acquire ${collateralSym} Collateral via Jupiter v6`,
        subtitle: isVi
          ? `Đổi USDC → ${collateralSym} theo vốn tự có trên thanh trượt`
          : `Swap USDC → ${collateralSym} matching your equity slider`,
        inputSymbol: "USDC",
        outputSymbol: collateralSym,
        amountFormula: "equityUsd",
        fundingSource: "wallet",
        conditionFormula: "equityUsd >= 1",
      },
      {
        id: "step_kamino_borrow",
        protocol: "kamino",
        action: "borrow",
        title: isVi
          ? `Thế chấp ${collateralSym} & vay USDC trên Kamino Lend`
          : `Collateralize ${collateralSym} & Borrow USDC on Kamino`,
        subtitle: isVi
          ? `Nạp ${collateralSym} thế chấp và vay USDC theo mức đòn bẩy đã chọn (ngưỡng thanh lý 80%)`
          : `Deposit ${collateralSym} collateral and borrow USDC at selected leverage (80% liq. threshold)`,
        inputSymbol: collateralSym,
        outputSymbol: "USDC",
        amountFormula: "debtUsd",
        collateralAmountFormula: "equityUsd",
        collateralSymbol: collateralSym,
        fundingSource: "prior-step",
        dependsOnStepId: "step_acquire_collateral",
        conditionFormula: "debtUsd >= 1",
      },
    ],
    notes: isVi
      ? "Mô hình định giá CLMM Uniswap V3 / Orca từng đoạn trên [Pa, Pb] với 0% phí ngoài vùng, ngưỡng thanh lý 80% và lãi vay tích lũy."
      : "Uses exact piecewise Uniswap V3 / Orca CLMM collateral valuation over [Pa, Pb] with 0% fees outside range, 80% liquidation threshold, and accrued borrow interest.",
  };
}

export function buildDcaLadderFallbackSpec(
  pool: SolanaPool | null,
  isVi = false,
): GenUiAppSpec {
  const symbol = pool?.baseSymbol ?? "SOL";
  return {
    version: "1.0",
    badge: "DCA Dip Ladder",
    subtitle: `${symbol} weighted dip-buying ladder vs lump-sum spot breakeven planner`,
    inputs: [
      { key: "totalBudgetUsd", label: "Total Budget", kind: "slider", min: 200, max: 100_000, step: 200, defaultValue: 5_000, unit: "$" },
      { key: "tranches", label: "Ladder Rungs", kind: "slider", min: 2, max: 10, step: 1, defaultValue: 5 },
      { key: "maxDropPct", label: "Deepest Dip", kind: "slider", min: 5, max: 70, step: 1, defaultValue: 35, unit: "%" },
      { key: "dipTilt", label: "Dip Weight Tilt", kind: "slider", min: 1, max: 3, step: 0.25, defaultValue: 1.5, unit: "x" },
      { key: "targetPricePct", label: "Exit vs Spot", kind: "slider", min: -40, max: 200, step: 1, defaultValue: 40, unit: "%" },
      { key: "filledPct", label: "Ladder Filled", kind: "slider", min: 20, max: 100, step: 1, defaultValue: 100, unit: "%" },
    ],
    computed: [
      { key: "deployedUsd", formula: "totalBudgetUsd * (filledPct / 100)" },
      { key: "cashReserveUsd", formula: "totalBudgetUsd - deployedUsd" },
      { key: "tiltFactor", formula: "clamp(0.5 + (dipTilt - 1) * 0.16, 0.5, 0.85)" },
      { key: "rungSpreadFactor", formula: "0.75 + 0.25 * safeDiv(tranches - 1, max(tranches, 1))" },
      { key: "effectiveDropPct", formula: "maxDropPct * (filledPct / 100) * tiltFactor * rungSpreadFactor" },
      { key: "avgEntryPrice", formula: "spotPrice * max(1 - effectiveDropPct / 100, 0.1)" },
      { key: "discountVsSpotPct", formula: "pct(spotPrice - avgEntryPrice, spotPrice)" },
      { key: "tokensAccumulated", formula: "safeDiv(deployedUsd, avgEntryPrice)" },
      { key: "targetPrice", formula: "spotPrice * max(1 + targetPricePct / 100, 0.05)" },
      { key: "exitValueUsd", formula: "tokensAccumulated * targetPrice + cashReserveUsd" },
      { key: "netProfitUsd", formula: "exitValueUsd - totalBudgetUsd" },
      { key: "netRoiPct", formula: "pct(netProfitUsd, totalBudgetUsd)" },
      { key: "profitVnd", formula: "netProfitUsd * usdToVnd" },
      { key: "breakevenMovePct", formula: "pct(avgEntryPrice - spotPrice, spotPrice)" },
    ],
    widgets: [
      {
        type: "kpi-grid", title: "Ladder Execution Summary",
        items: [
          { label: "Avg Entry", formula: "avgEntryPrice", format: "price" },
          { label: "Projected PnL", formula: "netProfitUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: "Net ROI", formula: "netRoiPct", format: "pct_signed", positiveWhen: "gt0" },
          { label: "Spot Discount", formula: "discountVsSpotPct", format: "pct", positiveWhen: "gt0" },
          { label: "Tokens Bought", formula: "tokensAccumulated", format: "number" },
          ...(isVi
            ? [{ label: "PnL (VND)", formula: "profitVnd", format: "vnd" as const, positiveWhen: "gt0" as const }]
            : [{ label: "Breakeven Move", formula: "breakevenMovePct", format: "pct_signed" as const, positiveWhen: "lt0" as const }]),
        ],
      },
      {
        type: "alert", conditionFormula: "targetPrice < avgEntryPrice", severity: "danger",
        title: "Below Breakeven", message: "Exit target sits below weighted DCA average entry.",
        metricFormula: "netProfitUsd", metricFormat: "usd_signed",
      },
      {
        type: "gauge", label: "Discount Below Spot", valueFormula: "discountVsSpotPct", min: 0, max: 50,
        warnAt: 8, dangerAt: 3, invertDanger: true, format: "pct",
        caption: "Larger dip tilt pushes average entry deeper below live spot price",
      },
      {
        type: "chart", title: "DCA Ladder vs Lump-Sum Payoff", chartType: "line", xVar: "targetPricePct",
        xMin: -50, xMax: 150, steps: 26, xLabel: "Exit vs Spot", xFormat: "pct_signed", yFormat: "usd_signed",
        referenceXFormula: "breakevenMovePct", referenceXLabel: "Breakeven", zeroLine: true,
        series: [
          { key: "dcaPnl", label: "DCA Ladder PnL", formula: "netProfitUsd", color: "emerald" },
          { key: "lumpPnl", label: "Lump-Sum PnL", formula: "totalBudgetUsd * (targetPricePct / 100)", color: "sky" },
        ],
      },
      {
        type: "scenario-table", title: "Exit Target Matrix", rowVar: "targetPricePct",
        rowValues: [-40, -20, 0, 25, 50, 100], rowLabel: "Exit Move", rowLabelFormat: "pct_signed",
        columns: [
          { label: "Exit Price", formula: "targetPrice", format: "price" },
          { label: "Total Value", formula: "exitValueUsd", format: "usd" },
          { label: "Net PnL", formula: "netProfitUsd", format: "usd_signed", highlightNegative: true },
          { label: "ROI", formula: "netRoiPct", format: "pct_signed", highlightNegative: true },
        ],
      },
      {
        type: "breakdown", title: "Budget Allocation (100%)",
        items: [
          { label: "Deployed Capital", formula: "deployedUsd", format: "usd", color: "sky" },
          { label: "Dry Powder (USDC)", formula: "cashReserveUsd", format: "usd", color: "amber" },
        ],
      },
    ],
    notes: "Weights deeper rungs more heavily as Dip Weight Tilt increases; dry powder remains in USDC.",
  };
}
