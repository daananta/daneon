import type { WhiteboardGraphState } from "@/whiteboard/types";

// 1. RSI-14 Technical Indicator (Wilder smoothing; equals SMA-14 on exactly 15 bars)

export function computeRsi14(closes: number[]): number | null {
  const valid = closes.filter((n) => typeof n === "number" && Number.isFinite(n));
  if (valid.length < 15) return null;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= 14; i++) {
    const delta = valid[i] - valid[i - 1];
    if (delta > 0) gainSum += delta;
    else if (delta < 0) lossSum += -delta;
  }

  let avgGain = gainSum / 14;
  let avgLoss = lossSum / 14;

  for (let i = 15; i < valid.length; i++) {
    const delta = valid[i] - valid[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * 13 + gain) / 14;
    avgLoss = (avgLoss * 13 + loss) / 14;
  }

  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;

  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);
  const clamped = Math.min(100, Math.max(0, rsi));
  return Math.round(clamped * 10) / 10;
}

// 2. Zero-Latency Slash-Command Parser & Natural Prompt Fast-Path

export type ParsedSlashCommand =
  | { kind: "compare"; symbols: string[]; preset?: "ai-meme" | "rwa" | "top" }
  | { kind: "whale"; symbol: string }
  | { kind: "save"; name: string }
  | { kind: "load"; name: string }
  | { kind: "reset" };

export interface SlashCommandCatalogItem {
  command: string;
  example: string;
  labelVi: string;
  labelEn: string;
  accent: "sky" | "emerald" | "amber";
}

export const SLASH_COMMAND_CATALOG: ReadonlyArray<SlashCommandCatalogItem> = [
  {
    command: "/compare",
    example: "/compare $SOL $cbBTC $WETH",
    labelVi: "So sánh đa token trực tiếp (Chart + RSI-14 + Holders)",
    labelEn: "Live side-by-side multi-token comparison (Charts + RSI-14 + Holders)",
    accent: "sky",
  },
  {
    command: "/ai-meme",
    example: "/ai-meme",
    labelVi: "So sánh Top 3 Memecoin hệ AI Solana hot nhất",
    labelEn: "Compare Top 3 trending Solana AI meme tokens",
    accent: "emerald",
  },
  {
    command: "/compare rwa",
    example: "/compare rwa",
    labelVi: "So sánh Top 3 tài sản RWA Solana (NVDAx, PAXG...)",
    labelEn: "Compare Top 3 Solana RWA assets (NVDAx, PAXG...)",
    accent: "amber",
  },
  {
    command: "/whale",
    example: "/whale $SOL",
    labelVi: "Bóc tách Top 3 ví cá voi gom mạnh & nến đột biến",
    labelEn: "Spike detector & Top 3 net-accumulating whale wallets",
    accent: "emerald",
  },
  {
    command: "/save",
    example: "/save ChienLuocSOL",
    labelVi: "Lưu bố cục Terminal hiện tại theo tên",
    labelEn: "Save current Terminal workspace under a name",
    accent: "sky",
  },
  {
    command: "/load",
    example: "/load ChienLuocSOL",
    labelVi: "Mở lại Workspace đã lưu theo tên",
    labelEn: "Load a previously saved Workspace by name",
    accent: "sky",
  },
  {
    command: "/reset",
    example: "/reset",
    labelVi: "Đặt lại Terminal về SOL/USDC mặc định",
    labelEn: "Reset Terminal to the default SOL/USDC view",
    accent: "amber",
  },
];

const SYMBOL_STOPWORDS = new Set([
  "VS",
  "AND",
  "VA",
  "VÀ",
  "WITH",
  "CUNG",
  "TOKEN",
  "TOKENS",
  "COIN",
  "COINS",
  "SOLANA",
  "VOLUME",
  "HOLDERS",
  "HOLDER",
  "TVL",
  "APR",
  "APY",
  "USD",
  "VND",
  "DEX",
  "LP",
  "AI",
  "RWA",
  "RSI",
  "TOP",
  "HOT",
  "MEME",
  "MEMECOIN",
  "CHART",
  "PRICE",
]);

const KNOWN_SOLANA_TICKERS = new Set([
  "SOL",
  "ETH",
  "WETH",
  "BTC",
  "CBBTC",
  "WBTC",
  "JUP",
  "WIF",
  "BONK",
  "POPCAT",
  "FARTCOIN",
  "AI16Z",
  "GOAT",
  "GRIFFAIN",
  "VIRTUAL",
  "ZEREBRO",
  "RAY",
  "ORCA",
  "JTO",
  "PYTH",
  "JLP",
  "MSOL",
  "JITOSOL",
  "USDC",
  "USDT",
  "PAXG",
  "NVDAX",
  "TSLAX",
  "AAPLX",
  "SPYX",
  "PENGU",
  "TRUMP",
  "BOME",
  "MEW",
  "RNDR",
  "RENDER",
  "HNT",
  "DRIFT",
  "KMNO",
  "PYUSD",
]);

function cleanSymbolToken(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^\$+/, "")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "")
    .toUpperCase();
  if (!stripped || stripped.length > 14 || !/^[A-Z0-9]+$/.test(stripped)) return "";
  if (/^\d+$/.test(stripped)) return "";
  return stripped;
}

function dedupeMax(symbols: string[], max = 4): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const sym of symbols) {
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
    if (out.length >= max) break;
  }
  return out;
}

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return null;

  const firstSpace = trimmed.search(/\s/);
  const cmd = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? "" : trimmed.slice(firstSpace).trim();

  if (cmd === "/ai-meme" || cmd === "/meme" || cmd === "/ai") {
    return { kind: "compare", symbols: [], preset: "ai-meme" };
  }

  if (cmd === "/compare" || cmd === "/cmp") {
    if (!rest) return { kind: "compare", symbols: [], preset: "top" };
    const lowerRest = rest.toLowerCase();
    if (
      lowerRest === "ai" ||
      lowerRest === "ai-meme" ||
      lowerRest === "aimeme" ||
      lowerRest === "ai meme" ||
      lowerRest === "meme" ||
      lowerRest === "memes"
    ) {
      return { kind: "compare", symbols: [], preset: "ai-meme" };
    }
    if (lowerRest === "rwa" || lowerRest === "gold") {
      return { kind: "compare", symbols: [], preset: "rwa" };
    }
    if (lowerRest === "top" || lowerRest === "hot" || lowerRest === "trending") {
      return { kind: "compare", symbols: [], preset: "top" };
    }

    const parts = rest.split(/[\s,/&+]+/);
    const symbols = dedupeMax(
      parts
        .map(cleanSymbolToken)
        .filter((s) => s.length >= 2 && !SYMBOL_STOPWORDS.has(s)),
      4,
    );
    if (symbols.length > 0) {
      return { kind: "compare", symbols };
    }
    return { kind: "compare", symbols: [], preset: "top" };
  }

  if (cmd === "/whale" || cmd === "/whales") {
    if (!rest) return { kind: "whale", symbol: "" };
    const firstArg = rest.split(/[\s,]+/)[0] ?? "";
    return { kind: "whale", symbol: cleanSymbolToken(firstArg) };
  }

  if (cmd === "/save") {
    return { kind: "save", name: rest || "Workspace" };
  }

  if (cmd === "/load" || cmd === "/open") {
    return { kind: "load", name: rest };
  }

  if (cmd === "/reset" || cmd === "/clear") {
    return { kind: "reset" };
  }

  return null;
}

const BESPOKE_AGENT_GUARD_RE =
  /\b(what-?if|tight\s+lp|wide\s+lp|clmm|monte\s*carlo|dca|ladder|borrow(?:ing|ed)?|liquidation|backtest|token-?2022|slippage|leverage|hedge|micro-?app|impermanent\s*loss|il|hodl|lp|liquidity\s*provid\w*|fee\s*yield|stop[\s-]*loss|take[\s-]*profit|ltv|lltv|stake|staking|kamino|jito|jitosol|marinade|msol|orca|raydium|meteora|jupiter|rebalance|portfolio|max\s*loss|loss\s*budget|crash|shock|stress|holding|execution\s*steps?)\b|±|tách\s*2\s*nhánh|vay(?:\s+thêm)?|giá\s+thanh\s+lý|rải\s+lp|bảng\s+tính|thêm\s+thanh\s+trượt|thêm\s+cột|đổi\s+sang|dựng\s+rổ|cung\s+cấp\s+thanh\s+khoản|phí\s+lp|mô\s+phỏng|chốt\s+lời|cắt\s+lỗ|lỗ\s*tối\s*đa|không\s*(?:muốn\s*)?(?:lỗ\s*)?(?:quá|vượt\s*quá|hơn)\s*\$|ngân\s*sách\s*(?:chịu\s*)?lỗ|phòng\s*vệ|phòng\s*thủ|bảo\s*vệ|tái\s*cân\s*bằng|kế\s*hoạch|chiến\s*lược|phương\s*án|danh\s*mục|đang\s*giữ|giữ\s*nguyên|sập|sốc\s*giá|gửi\s+(?:usdc|usdt|kamino|lấy\s*lãi)|lấy\s*lãi|chuyển\s*(?:một\s*phần\s*)?sang|(?:các\s*)?bước\s*thực\s*thi|quy\s*trình\s*thực\s*thi/i;

const STRATEGY_NUMERIC_CUE_RE =
  /\$\s*\d|\b\d[\d.,]*\s*(?:k|m)?\s*\$|\b\d[\d.,]*\s*(?:k|m)?\s*(?:usd|usdc|usdt|pyusd|sol|wsol|eth|weth|btc|cbbtc|paxg|jup|wif|bonk|jitosol|msol|đô|dollars?|triệu|vnd)\b|[-−–+]?\d+(?:\.\d+)?\s*%|\b\d{1,3}\s*(?:ngày|days?|d|tuần|weeks?|wks?|tháng|months?|mos?|năm|years?|yrs?)(?!\p{L})/iu;

function extractNaturalSymbols(prompt: string): string[] {
  // Collapse explicit pool pair notations (e.g. "SOL/USDC", "NVDAx/USDC") to their base token
  // so a single trading pair is never misread as two distinct tokens to compare.
  const normalizedPrompt = prompt.replace(
    /\b([A-Za-z][A-Za-z0-9]{1,11})\s*\/\s*(USDC|USDT|SOL|WSOL|PYUSD|USD)\b/gi,
    "$1",
  );
  const found: string[] = [];

  // 1. Explicit $TICKER tags first
  for (const m of normalizedPrompt.matchAll(/\$([A-Za-z][A-Za-z0-9]{1,11})\b/g)) {
    const sym = cleanSymbolToken(m[1]);
    if (sym && !SYMBOL_STOPWORDS.has(sym)) found.push(sym);
  }

  // 2. Known Solana / crypto tickers anywhere in the prompt (case-insensitive)
  for (const m of normalizedPrompt.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,11})\b/g)) {
    const upper = m[1].toUpperCase();
    if (KNOWN_SOLANA_TICKERS.has(upper)) {
      found.push(upper);
    }
  }

  return dedupeMax(found, 4);
}

export function detectInstantCommandFromNaturalPrompt(prompt: string): ParsedSlashCommand | null {
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return parseSlashCommand(trimmed);

  // Never intercept strategy/portfolio/defensive/loss-budget/simulation/multi-clause analytical prompts
  if (
    /\?|\b(?:why|explain|how|without|no|not|avoid|never|don't|sign|execute)\b|tại sao|không|đừng|vì sao|chỉ phân tích|ký giao dịch/i.test(trimmed) ||
    BESPOKE_AGENT_GUARD_RE.test(trimmed) ||
    STRATEGY_NUMERIC_CUE_RE.test(trimmed) ||
    (trimmed.length > 90 && /\d/.test(trimmed))
  ) {
    return null;
  }

  const lower = trimmed.toLowerCase();

  // 1. AI / Meme multi-token comparison fast-path
  const hasCompareIntent =
    /\b(compare|comparison|vs\.?|versus|side[- ]by[- ]side|top\s*[234])\b|so\s*sánh/i.test(lower);
  const hasAiMemeIntent =
    /\b(ai[\s-]*meme|memecoins?|meme\s+coins?|ai\s+agents?|ai\s+tokens?)\b|hệ\s*ai|memecoin/i.test(
      lower,
    );

  if (hasCompareIntent && hasAiMemeIntent) {
    return { kind: "compare", symbols: [], preset: "ai-meme" };
  }

  // 2. Whale accumulation / spike catalyst fast-path
  const hasWhaleIntent =
    /\b(whales?|smart\s*money|accumulat(?:or|ors|ing|ion)|top\s*buyers?|candle\s*spikes?)\b|cá\s*voi|ví\s+lớn|gom\s+(mạnh|hàng)|nến.*(tăng|đột\s*biến)/i.test(
      lower,
    );
  if (hasWhaleIntent) {
    const syms = extractNaturalSymbols(trimmed);
    return { kind: "whale", symbol: syms[0] ?? "" };
  }

  // 3. Explicit multi-symbol comparison fast-path (2..4 tickers)
  if (hasCompareIntent) {
    const syms = extractNaturalSymbols(trimmed);
    if (syms.length >= 2) {
      return { kind: "compare", symbols: syms };
    }
    if (/\brwa\b|tài\s*sản\s*thực/i.test(lower)) {
      return { kind: "compare", symbols: [], preset: "rwa" };
    }
  }

  return null;
}

// 3. Named Workspace Persistence Store (SSR-safe localStorage)

export const WORKSPACES_STORAGE_KEY = "daneon_workspaces_v1";
const MAX_SAVED_WORKSPACES = 20;

export interface SavedWorkspace {
  id: string;
  name: string;
  savedAt: string;
  activePoolAddress: string;
  nodeCount: number;
  graph: WhiteboardGraphState;
}

function getSafeStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidSavedWorkspace(item: unknown): item is SavedWorkspace {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
  const r = item as Record<string, unknown>;
  const graph = r.graph as Record<string, unknown> | undefined;
  return (
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.name === "string" &&
    r.name.length > 0 &&
    typeof r.savedAt === "string" &&
    typeof r.activePoolAddress === "string" &&
    typeof r.nodeCount === "number" &&
    typeof graph === "object" &&
    graph !== null &&
    Array.isArray(graph.nodes) &&
    Array.isArray(graph.edges)
  );
}

function persistWorkspaces(list: SavedWorkspace[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function loadSavedWorkspaces(): SavedWorkspace[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(WORKSPACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidSavedWorkspace)
      .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  } catch {
    return [];
  }
}

export function upsertSavedWorkspace(
  name: string,
  graph: WhiteboardGraphState,
  activePoolAddress: string,
): SavedWorkspace[] {
  const cleanName = name.trim().slice(0, 60) || "Workspace";
  const existing = loadSavedWorkspaces();
  const keyLower = cleanName.toLowerCase();
  const match = existing.find((w) => w.name.toLowerCase() === keyLower);

  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24) || "ws";

  const entry: SavedWorkspace = {
    id: match?.id ?? `ws_${slug}_${Date.now().toString(36)}`,
    name: cleanName,
    savedAt: new Date().toISOString(),
    activePoolAddress,
    nodeCount: graph.nodes.length,
    graph: {
      nodes: [...graph.nodes],
      edges: [...graph.edges],
    },
  };

  const next = [entry, ...existing.filter((w) => w.id !== entry.id)].slice(0, MAX_SAVED_WORKSPACES);
  persistWorkspaces(next);
  return next;
}

export function deleteSavedWorkspace(id: string): SavedWorkspace[] {
  const next = loadSavedWorkspaces().filter((w) => w.id !== id);
  persistWorkspaces(next);
  return next;
}
