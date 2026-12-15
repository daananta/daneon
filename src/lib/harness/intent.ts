import { normalizeAssetSymbol, sameOnChainAsset } from "@/lib/strategy-ir/assets";
import type { StrategyCapital } from "@/lib/strategy-ir/schema";

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replaceAll("đ", "d").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

function amountNumber(raw: string, vi: boolean) {
  const groups = raw.split(/[,.]/);
  if (groups.length > 2 && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) return NaN;
  const sep = raw[groups[0].length];
  const thousands = groups[0] !== "0" && groups[1]?.length === 3 &&
    (sep === "," || vi || groups.length > 2);
  return Number((thousands ? raw.replaceAll(sep, "") : raw).replace(",", "."));
}

const lossBefore = /(?:max(?:imum)? loss(?: of)?|loss (?:limit|budget|cap)(?: of)?|lose (?:up to|at most|no more than)|lo (?:toi da|qua|khong qua)|muc lo|chiu lo)(?: la| of| is)?\s*[:=]?\s*$/;
const lossAfter = /^\s*(?:max(?:imum)? loss|loss (?:cap|limit|budget)|lo toi da)\b/;
const lossAfterFollowingAmount = (s: string) => /^\s*(?:max(?:imum)? loss(?: budget)?|loss (?:cap|limit|budget)|lo toi da)(?: is| la| of)?\s*[:=]?\s*\$?\d/.test(s);
const negative = "\\b(?:no|never|without|avoid|skip|exclude|refuse|chua|not|don't|dont|cannot|khong|ko|cam|tranh|bo|dung bao gio|dung co)\\b(?:\\s+(?:want|to|use|using|any|more|additional|new|do|take|out|muon|duoc|su|dung|co|can|di|tham|gia|mo|vi|the|theo|tren|qua|a|bat|ky|them|khoan|lenh))*\\s+";
export const denied = (text: string, word: string) => new RegExp(negative + "(?:" + word + ")\\b").test(text);
const debt = "vay|borrowing|borrow|loans?|debt|leverage[d]?|don bay|loops?|margin|ltv";
const pool = "lp|clmm|liquidity providing|provide liquidity|cung cap thanh khoan";
export const lpVenues = ["orca", "raydium", "meteora"] as const;
export type LpVenue = (typeof lpVenues)[number];
export const isLpVenue = (v: string): v is LpVenue => (lpVenues as readonly string[]).includes(v);
export const protocols = ["jito", "marinade", "blazestake", "kamino", "marginfi", "drift", ...lpVenues] as const;

/** A dollar loss ceiling, percentage, or active chart isn't a funding source. */
function money(prompt: string, vi: boolean) {
  const funds: StrategyCapital[] = [];
  let loss: number | undefined;
  let invalid = false;
  for (const m of prompt.matchAll(/(?<![\w.,])(-?\$?)(\d+(?:[.,]\d+)*)\s*(k)?(?:\s*(usdc|usdt|usd|sol))?(?![\w]|[.,]\d)/gi)) {
    if (!m[1].includes("$") && !m[4]) continue;
    const symbol = m[1].includes("$") ? "usdc" : m[4].toLowerCase();
    const amount = amountNumber(m[2], vi && symbol !== "sol") * (m[3] ? 1000 : 1);
    if (m[1].includes("-") || !Number.isFinite(amount) || amount <= 0 || amount > 1e9) invalid = true;
    const before = prompt.slice(0, m.index);
    const after = prompt.slice(m.index! + m[0].length);
    if (lossBefore.test(before) || (lossAfter.test(after) && !lossAfterFollowingAmount(after))) {
      if (symbol === "sol" || (loss !== undefined && loss !== amount)) invalid = true;
      loss = amount;
    } else {
      funds.push({ amount, denomination: symbol === "sol" ? "token" : "usd",
        symbol: symbol === "usd" ? "USDC" : symbol.toUpperCase() });
    }
  }
  const capital: StrategyCapital | undefined = funds.at(0);
  if (funds.some(f => f.amount !== capital?.amount || f.symbol !== capital.symbol)) invalid = true;
  return { capital, loss, invalid };
}

const skip = new Set((
  "AND OR THE A AN VA HOAC VOI TO IN OF FOR ON THIS TOKEN COIN USING WITH INTO NOW TODAY " +
  "USDC USD USDT LP LTV APY APR CLMM SL TP DCA SOLANA RWA HODL DEX JITO KAMINO JUPITER TAI TREN CHO " +
  "NAY DO CO TOI MUON MUA BAN THI NGAY KHONG NUA DUOC CAN SE NEN CHUA BAO VAO LAM MA MAT " +
  "TRONG CON IS IT HAS DOES DA SAU NHU NOI GIA GI LA RUI RO THAT SAFE AROUND SCAM EXIT RISK " +
  "HERE ABOUT SAN THANH CHI WHY LIQUIDITY PRICE PRICES MARKET VALUE ASSET PORTFOLIO ORDER LENH "
).trim().split(" "));

const PROTOCOL_TICKERS = new Set([
  "JITO",
  "KAMINO",
  "JUPITER",
  "ORCA",
  "RAYDIUM",
  "METEORA",
  "DRIFT",
  "MARINADE",
  "BLAZESTAKE",
  "MARGINFI",
]);

export function explicitAsset(prompt: string): string | undefined {
  const folded = fold(prompt);
  const directTargetPatterns = [
    /(?:\btoken|\bcoin|\bticker)\s+\$?([a-z][a-z0-9_]{1,19})\b/i,
    /(?:\bmua|\bbuy(?:ing)?|\bpurchase|\benter(?:ing)?|\bswap (?:to|into))\s+(?:(?:\$?\d[\d,.]*k?)\s*(?:usd[ct]?\b)?\s*(?:of |worth of |in |vao |cho )?)?\$?([a-z][a-z0-9_]{1,19})\b/i,
    /(?:\bcheck|phan tich|kiem tra)\s+\$?([a-z][a-z0-9_]{1,19})\b/i,
  ];
  const targets: Array<[RegExp, boolean]> = [
    [/\b(?:if|neu|gia su)\s+(?:gia |the price of )?\$?([a-z][a-z0-9_]{1,19})\s+(?:falls?|drops?|crashes?|rises?|goes|giam|tang|mat|sap)\b/, false],
    [/\bis\s+\$?([a-z][a-z0-9_]{1,19})\s+(?:(?:a|an) )?(?:safe|scam|honeypot|rug pull|fake)\b/, false],
    [/\b([a-z][a-z0-9_]{1,19})\s+co\s+(?:dau hieu |phai |la )*(?:lua dao|an toan|rui ro|scam|gia mao)\b/, false],
    [/\b(?:drawdown|volatility|liquidity|pools?|holders?)\s+(?:for|of|on|cua)\s+\$?([a-z][a-z0-9_]{1,19})\b/, false],
    ...directTargetPatterns.map((re): [RegExp, boolean] => [re, true]),
    [/(?:\busdc|\busd|\$\d[\d,.]*k?)\s+(?:of |worth of |in |vao |cho )?\$?([a-z][a-z0-9_]{1,19})\b/i, false],
  ];
  for (const [re, allowProtocolTicker] of targets) {
    const sym = re.exec(folded)?.[1]?.toUpperCase();
    if (sym && (!skip.has(sym) || (allowProtocolTicker && PROTOCOL_TICKERS.has(sym)))) {
      return normalizeAssetSymbol(sym);
    }
  }
  const names = prompt.match(/(?<![\p{L}\d])\$?[A-Z][A-Z0-9_]{1,19}\b/gu)
    ?.map(v => v.replace("$", "")).filter(t => !skip.has(t));
  if (names?.length === 1) return normalizeAssetSymbol(names[0]);
}

// A named exclusion may qualify one separate, explicit action. Ambiguous
// negation, disjunctions and conflicting instructions stay read-only.
const purchase = "buy(?:ing)?|purchase|mua";
const namedBan = new RegExp("^(?:do )?" + negative + "(?:" + purchase + ") (?:token |coin )?\\$?([a-z][a-z0-9_]{1,19})$");

const isDeposit = (s: string) => /\b(?:supply|deposit|gui)\b/.test(s) &&
  /\b(?:kamino|drift|marginfi)\b/.test(s) && !denied(s, "supply|deposit|gui");

interface PurchaseIntent {
  buy: boolean;
  target?: string;
  blockedBuy?: boolean;
  restrictedTo?: "spot" | "supply";
}

function purchaseIntent(text: string, prompt: string, capital?: StrategyCapital): PurchaseIntent {
  const action = /\b(?:mua|buy(?:ing)?|purchase|enter(?:ing)?|swap into|vao lenh)\b/g;
  if (!denied(text, purchase)) return { buy: action.test(text), target: explicitAsset(prompt) };

  const blocked = { buy: false, blockedBuy: true };
  const exclusions: string[] = [];
  const remaining: string[] = [];
  for (const clause of text.split(/[;!?]|\.(?!\d)|,(?!\d)/).map(s => s.trim())) {
    if (!denied(clause, purchase)) {
      remaining.push(clause);
      continue;
    }
    const symbol = namedBan.exec(clause)?.[1];
    if (!symbol || skip.has(symbol.toUpperCase()) || /^(?:anything|nothing|any|more|them|this|that|it|gi|nua|nay)$/.test(symbol)) return blocked;
    exclusions.push(symbol);
  }
  if (!exclusions.length) return blocked;

  const positive = remaining.join(". ");
  if (!capital) return { ...blocked, target: explicitAsset(positive) };
  if (/\b(?:or|hoac|nothing|anything|something|none|neither|either)\b/.test(positive)) return blocked;
  const requests = remaining.flatMap(s => [...s.matchAll(action)].map(m => s.slice(m.index)));
  const supply = isDeposit(positive);
  if (requests.length === 1 && !supply) {
    const [request] = requests;
    if (/\b(?:va|and)\b(?!\s+(?:sl|tp|stop|take|cat|chot)\b)/.test(request)) return blocked;
    const target = explicitAsset(request);
    if (target && !exclusions.some(a => sameOnChainAsset(a, target))) {
      return { buy: true, target, restrictedTo: "spot" };
    }
  }
  if (!requests.length && supply &&
      /^(?:USDC|USDT)$/.test(capital.symbol) && !exclusions.some(a => sameOnChainAsset(a, capital.symbol))) {
    return { buy: false, restrictedTo: "supply" };
  }
  return blocked;
}

function readPeriod(text: string, replay: boolean) {
  if (!replay) {
    const horizon = /\b(\d+)\s*[- ]?(days?|d|ngay|weeks?|tuan)\b/.exec(text);
    const days = horizon ? Number(horizon[1]) * (/week|tuan/.test(horizon[2]) ? 7 : 1) : undefined;
    return { days, ambiguousPeriod: false };
  }
  // A range, a fractional quantity or an unsupported time unit must not turn
  // into a different lookback or an open-ended request.
  const normalized = text.replace(/\b(?:one|a|mot)(?=[ -]+(?:days?|weeks?|ngay|tuan)\b)/g, "1");
  const periods = [...normalized.matchAll(/(?<![\w.,])(-?\d+(?:[.,]\d+)*)\s*-?(days?|d|ngay|weeks?|wks?|w|tuan)\b/g)];
  const period = periods[0];
  const days = period ? Number(period[1]) * (/^(?:w|tuan)/.test(period[2]) ? 7 : 1) : undefined;
  const ambiguousPeriod = periods.length > 1 || !!period && /[.,]/.test(period[1]) ||
    /(?<![$\w.,])\d+\s*(?:[-–—/]|to|or|and|den|hoac|hay|va)\s*\d+\s*-?(?:days?|d|ngay|weeks?|wks?|w|tuan)\b/.test(normalized) ||
    /\d\s*-?(?:months?|mos?|thang|years?|yrs?|y|nam|hours?|hrs?|gio|h)\b/.test(text) ||
    !period && /\b(?:days?|ngay|weeks?|wks?|tuan|months?|thang|years?|nam|hours?|gio)\b/.test(text);
  return { days, ambiguousPeriod };
}

const SHOCK_STOP_WORDS = new Set([
  "BY", "TO", "AT", "OF", "FOR", "ON", "CUA", "PRICE", "GIA", "XUONG", "VE", "THANH", "LA", "O",
  "MUC", "TOI", "AND", "VA", "THE", "SET", "CHANGE", "DOI", "CHINH", "DAT", "RESET", "ADJUST",
  "SOLANA", "SHOCK", "SOC", "LTV", "APR", "APY", "RANGE", "BAND", "RESERVE", "HORIZON", "DAYS",
  "NGAY", "IF", "NEU", "SU", "DOWN", "UP", "DROP", "DROPS", "FALL", "FALLS", "RISE", "RISES",
  "GIAM", "TANG", "LEN", "WITH", "INTO", "FROM", "THIS", "THAT", "MY", "IT", "BY",
]);

function readShock(text: string): { shockPct?: number; shockAsset?: string; ambiguousShock?: boolean } {
  // Never confuse DCA tranches, conditional repay/SL/TP triggers with a shock slider directive.
  if (/\b(?:dca|tranche|repay|tra no|trigger|kich hoat|stop[ -]?loss|take[ -]?profit|cat lo|chot loi)\b/.test(text)) {
    return {};
  }
  const patterns: Array<{
    re: RegExp;
    assetGroup: number;
    downGroup: number;
    upGroup: number;
    signGroup: number;
    valGroup: number;
    requireAsset?: boolean;
  }> = [
    // Asset before shock keyword: "SOL price shock to -25%", "SOL shock -25%"
    {
      re: /(?<![\w$])\$?([a-z][a-z0-9_]{1,19})\s+(?:price\s+)?(?:shock|s[ou]c(?:\s+gia)?|bien dong gia)(?:\s+(?:(down|drops?|falls?|giam|xuong)|(up|rises?|tang|len)))?(?:\s+(?:by|to|at|of|xuong|ve|thanh|la|o muc|muc|toi))?\s*[:=]?\s*([+-]?)(\d+(?:[.,]\d+)?)\s*%/g,
      assetGroup: 1,
      downGroup: 2,
      upGroup: 3,
      signGroup: 4,
      valGroup: 5,
    },
    // Shock keyword before optional asset: "shock SOL by -25%", "set shock to -25%", "soc gia SOL -25%"
    {
      re: /\b(?:(?:price\s+)?shock|s[ou]c(?:\s+gia)?|bien dong gia)(?:\s+(?:for|of|on|cua))?(?:\s+\$?([a-z][a-z0-9_]{1,19}))?(?:\s+(?:price|gia))?(?:\s+(?:(down|drops?|falls?|giam|xuong)|(up|rises?|tang|len)))?(?:\s+(?:by|to|at|of|xuong|ve|thanh|la|o muc|muc|toi))?\s*[:=]?\s*([+-]?)(\d+(?:[.,]\d+)?)\s*%/g,
      assetGroup: 1,
      downGroup: 2,
      upGroup: 3,
      signGroup: 4,
      valGroup: 5,
    },
    // Explicit directional asset price move: "gia SOL giam 25%", "SOL drops 25%", "SOL rises 20%"
    {
      re: /(?:(?:\bgia\s+|\bprice of\s+))?\$?([a-z][a-z0-9_]{1,19})\s+(?:(drops?|falls?|crashes?|declines?|giam|sap)|(rises?|gains?|pumps?|tang))(?:\s+(?:by|to|of|xuong|len))?\s*([+-]?)(\d+(?:[.,]\d+)?)\s*%/g,
      assetGroup: 1,
      downGroup: 2,
      upGroup: 3,
      signGroup: 4,
      valGroup: 5,
      requireAsset: true,
    },
  ];
  const found: Array<{ pct: number; asset?: string }> = [];
  const seenSpans: Array<[number, number]> = [];
  for (const p of patterns) {
    for (const m of text.matchAll(p.re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (seenSpans.some(([s, e]) => start < e && end > s)) continue;
      const rawAsset = m[p.assetGroup]?.toUpperCase();
      const cleanedAsset = rawAsset && !SHOCK_STOP_WORDS.has(rawAsset) && !skip.has(rawAsset)
        ? normalizeAssetSymbol(rawAsset)
        : undefined;
      if (p.requireAsset && !cleanedAsset) continue;
      const hasDown = Boolean(m[p.downGroup]);
      const hasUp = Boolean(m[p.upGroup]);
      const rawSign = m[p.signGroup] ?? "";
      const mag = Number(m[p.valGroup].replace(",", "."));
      if (!Number.isFinite(mag)) continue;
      if ((hasDown && rawSign === "+") || (hasUp && rawSign === "-")) {
        return { ambiguousShock: true };
      }
      let pct: number;
      if (rawSign === "-") pct = -mag;
      else if (rawSign === "+") pct = mag;
      else if (hasDown) pct = -mag;
      else if (hasUp) pct = mag;
      else if (mag === 0) pct = 0;
      else return { ambiguousShock: true };
      seenSpans.push([start, end]);
      found.push({ pct: Object.is(pct, -0) ? 0 : pct, asset: cleanedAsset });
    }
  }
  if (found.length > 1) return { ambiguousShock: true };
  if (found.length === 1) return { shockPct: found[0].pct, shockAsset: found[0].asset };
  return {};
}

export function readIntent(prompt: string, locale: "vi" | "en") {
  const text = fold(prompt.replace(/mùa/gi, "season").replace(/đừng/gi, "never").replaceAll("−", "-"));
  const terms = money(text, locale === "vi" || /\p{M}/u.test(prompt.normalize("NFD")));
  const crash = terms.loss === undefined ? undefined :
    /(\d+(?:[.,]\d+)?)\s*%\s*(?:crash|drop|decline)\b/.exec(text)
    ?? /\b(?:crash|drop|giam|sap)(?:es|s)?(?: by| of)?\s*[-+]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text);
  const crashShockPct = crash ? -Number(crash[1].replace(",", ".")) : undefined;
  if (crashShockPct !== undefined && (!Number.isInteger(crashShockPct) || crashShockPct < -95 || crashShockPct > -5)) terms.invalid = true;
  const shockInfo = terms.loss === undefined ? readShock(text) : {};
  const noBorrow = denied(text, debt) || /\b(?:unleveraged|supply only|debt[- ]free|zero leverage|0%? ltv)\b/.test(text);
  const noLp = denied(text, pool + "|(?:orca|raydium|meteora) (?:lp|clmm)");
  const banned = protocols.filter(p => denied(text, "(?:(?:" + debt + "|" + pool + "|stake|staking|supply)(?: tren| qua| on| via| from| at)? )?" + p));
  const mentionedLpVenues = lpVenues.filter(v => new RegExp("\\b" + v + "\\b").test(text) && !banned.includes(v));
  const purchaseInfo = purchaseIntent(text, prompt, terms.capital);
  const hasStakeVerb = /\b(?:stake|staking)\b/.test(text) && !denied(text, "stake|staking");
  const buyingJitoTicker = Boolean(
    purchaseInfo.buy && purchaseInfo.target?.toUpperCase() === "JITO" && !hasStakeVerb
  );
  const stake = (hasStakeVerb || (/\bjito\b/.test(text) && !buyingJitoTicker)) && !denied(text, "stake|staking|jito");
  const stakeShare = /\b(?:stake|staking)(?: (?:via|qua|tren) jito)?\s+(\d+(?:[.,]\d+)?)\s*%(?!\s*(?:apy|apr|ltv))/.exec(text)
    ?? /\b(\d+(?:[.,]\d+)?)\s*%\s*(?:sol |of (?:my )?(?:sol|capital) |von )?(?:for |vao |de )?(?:stake|staking|jito)\b(?!\s*(?:apy|apr)\b)/.exec(text);
  const onlyStake = stake && /\b(?:(?:only|chi)(?: want to| muon)? (?:stake|staking|jito)|(?:stake|staking|jito) only)\b/.test(text);
  const borrow = !noBorrow && !onlyStake && (new RegExp("\\b(?:" + debt + ")\\b").test(text) || /\bkamino\s+\d+%/.test(text));
  const ltv = /(?:\bltv\b(?:\s+(?:of|to|at|xuong|con|la|ve|o muc|muc|toi))*\s*[:=]?\s*|\bkamino\s+)(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /(\d+(?:[.,]\d+)?)\s*%\s*ltv\b/.exec(text)
    ?? (borrow ? /\bvay\s+(\d+(?:[.,]\d+)?)\s*%(?!\s*(?:apr|apy)\b)/i.exec(text) : null);
  const band = /(?:±|\+\/?-)\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text);
  const replay = /\b(?:backtest|replay|kiem thu lich su)\b/.test(text);
  const { days, ambiguousPeriod } = readPeriod(text, replay);
  const reserve = /(?:giu (?:lai|nguyen)|de lai|keep|leave|set aside|reserve|hold back|du phong)\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /(\d+(?:[.,]\d+)?)\s*%(?:\s+(?:usdc|usdt|von|cash|lam|tien|in|as|a|stablecoin|capital|of|the|my)){0,6}\s*(?:du phong|reserve|aside|uninvested)\b/.exec(text);
  const reserveAsset = reserve && /(?:%\s*(?:in |bang )?|(?:in|bang) )\$?([a-z][\w]{1,19})\b(?=\s*(?:(?:as|lam|tien|in|a) )*(?:reserve|du phong)\b|[.!?]?$)/.exec(text)?.[1];
  const rate = (match: RegExpExecArray | null) => match ? Number(match[1].replace(",", ".")) : undefined;
  const stakeApy = stake ? rate(/\bapy\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /\b(\d+(?:[.,]\d+)?)\s*%\s*(?:(?:stake|staking)\s+)?apy\b/.exec(text)) : undefined;
  const borrowApr = borrow ? rate(/\b(?:apr vay|(?:borrow|borrowing|vay) apr)\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /\b(\d+(?:[.,]\d+)?)\s*%\s*(?:borrow(?:ing)? apr|apr vay)\b/.exec(text)) : undefined;
  const supply = !borrow && !stake && isDeposit(text);
  const supplyApr = supply ? rate(/\bapr\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /(\d+(?:[.,]\d+)?)\s*%\s*apr\b/.exec(text)) : undefined;
  const lp = /\b(?:lp|clmm|liquidity|thanh khoan|orca|raydium|meteora)\b/.test(text) && !noLp;
  const lpPairMatch = lp
    ? /(?:\b(?:lp|clmm|pool)\b\s+\$?([a-z][a-z0-9_.-]{1,19})\s*\/\s*\$?([a-z][a-z0-9_-]{1,19})\b|(?:^|[\s$])([a-z][a-z0-9_.-]{1,19})\/([a-z][a-z0-9_-]{1,19})(?=$|[\s,.;!?±)])\s+(?:lp|clmm|pool)\b)/i.exec(text)
    : null;
  const lpPair = lpPairMatch
    ? {
        baseAsset: normalizeAssetSymbol((lpPairMatch[1] ?? lpPairMatch[3]).toUpperCase()),
        quoteAsset: normalizeAssetSymbol((lpPairMatch[2] ?? lpPairMatch[4]).toUpperCase()),
      }
    : undefined;
  const lpApr = lp ? rate(/\b(?:(?:lp|clmm) apr|apr (?:lp|clmm))\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
    ?? /\b(\d+(?:[.,]\d+)?)\s*%\s*(?:(?:lp|clmm) apr|apr (?:lp|clmm))\b/.exec(text)
    ?? (!borrow && !supply ? /\bapr\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text)
      ?? /\b(\d+(?:[.,]\d+)?)\s*%\s*apr\b/.exec(text) : null)) : undefined;
  const threshold = rate(/\b(?:liquidation threshold|liq threshold|nguong thanh ly)\s*(?:of |la )?[:=]?\s*(\d+(?:[.,]\d+)?)\s*%/.exec(text));
  // Ambiguous, negative or conflicting rate requests must not silently become defaults.
  if ((text.match(/\bapr\b/g)?.length ?? 0) > [lpApr, borrowApr, supplyApr].filter(v => v !== undefined).length ||
      (text.match(/\bapy\b/g)?.length ?? 0) > Number(stakeApy !== undefined) ||
      (text.match(/\b(?:liquidation threshold|liq threshold|nguong thanh ly)\b/g)?.length ?? 0) > Number(threshold !== undefined)) {
    if (/\d\s*%/.test(text) && terms.capital && !/\b(?:what|explain|la gi)\b/.test(text)) terms.invalid = true;
  }
  const equal = /\b(?:chia deu|phan bo deu|equally|evenly|equal (?:parts|split)|50\s*\/\s*50)\b/.test(text) && !/\b(?:lp|clmm)\b/.test(text);
  const pair = /(?:chia deu|phan bo deu|between|across|into|equal parts|50\s*\/\s*50|split|equally|evenly)\s+(?:(?:\d[\d,.]*\s*(?:usdc?|usdt)|cho|vao|giua|between|across|into|evenly|equally)\s+)*\$?([a-z][\w]{1,19})\s*(?:va |and |[+/,&])\s*\$?([a-z][\w]{1,19})\b/.exec(text);
  const bareCapital = Boolean(terms.capital && !terms.invalid &&
    /^(?:(?:toi co|toi dang co|von(?: la)?|capital|i have|i've got|with|use|order(?: size)?|size)[: ]+)?\$?\d[\d.,]*k?\s*(?:usd[ct]?|sol)?[.!]?$/.test(text));
  const weights = [...text.matchAll(/\b(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:in |into |vao |to )?\$?([a-z][a-z0-9_]{1,19})\b/g)]
    .filter(m => !skip.has(m[2].toUpperCase()) && !/^(?:ltv|apy|apr|trong|ngay|for|range|stake|borrow|borrowed|von|reserve|capital|of|du|thi|sau|so|clmm|cash|loss|shock|down|up|with|max|at|over|price|from|and|con|giua|cac|neu|gia|when|so|tren)$/.test(m[2]))
    .map(m => ({ asset: normalizeAssetSymbol(m[2]), pct: Number(m[1].replace(",", ".")) }));
  const stop = /(?:\bsl\b|stop[ -]?loss|cat lo)\s*[:=]?\s*[-−]?(\d+(?:[.,]\d+)?)\s*%/.exec(text);
  const take = /(?:\btp\b|take[ -]?profit|chot loi)\s*[:=]?\s*\+?(\d+(?:[.,]\d+)?)\s*%/.exec(text);
  return { ...terms, bareCapital, text, noBorrow, noLp, banned, lpVenues: mentionedLpVenues, lpPair, stake, onlyStake, borrow, equal, crashShockPct,
    ...shockInfo,
    ...purchaseInfo,
    stakePct: stakeShare ? Number(stakeShare[1].replace(",", ".")) : undefined,
    stop: stop ? Number(stop[1].replace(",", ".")) : undefined,
    take: take ? Number(take[1].replace(",", ".")) : undefined,
    weights: weights.length >= 2 && !stake && !borrow && !band && !reserve && !stop && !take ? weights : undefined,
    split: equal && pair ? [normalizeAssetSymbol(pair[1]), normalizeAssetSymbol(pair[2])] : undefined,
    ltv: ltv ? Number(ltv[1].replace(",", ".")) : undefined,
    band: band ? Number(band[1].replace(",", ".")) : undefined,
    days,
    stakeApy, borrowApr, supplyApr, lpApr, threshold,
    reserveAsset: reserveAsset && !/^(?:of|my|in|as|a|cash|capital|von|du|tien|lam|reserve|aside|uninvested)$/.test(reserveAsset)
      ? normalizeAssetSymbol(reserveAsset) : undefined,
    reserve: reserve ? Number(reserve[1].replace(",", ".")) : undefined,
    replay, ambiguousPeriod,
  };
}

export type Intent = ReturnType<typeof readIntent>;
