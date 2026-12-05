import type { GenUiMathAudit } from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";

export const MAX_SESSIONS = 200;
export const SESSION_TTL_MS = 30 * 60_000;

export interface VerifiedPoolFact {
  poolAddress: string;
  symbol: string;
  quoteSymbol: string;
  priceUsd: number;
  reserveUsd: number;
  volume24hUsd: number;
  baseApr: number;
  sigmaAnnualPct?: number;
  unifiedRiskScore?: number;
  tokenProgram?: string;
  jupiterImpactPct?: number;
  recordedAt: number;
}

export interface VerifiedCalculationRecord {
  mode: string;
  summary: string;
  keyMetrics: Record<string, number | string>;
  recordedAt: number;
}

export interface HarnessSession {
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  verifiedFacts: Record<string, VerifiedPoolFact>;
  verifiedCalculations: VerifiedCalculationRecord[];
  lastMathAudit: GenUiMathAudit | null;
  turnCount: number;
  cumulativeLlmCalls: number;
}

const sessionMap = new Map<string, HarnessSession>();

function generateSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `ses_${ts}_${rand}`;
}

function sanitizeSessionId(raw?: string): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned.length >= 4 ? cleaned : "";
}

function pruneSessions(now: number): void {
  for (const [id, session] of sessionMap.entries()) {
    if (now - session.updatedAt > SESSION_TTL_MS) {
      sessionMap.delete(id);
    }
  }
  while (sessionMap.size > MAX_SESSIONS) {
    const oldestKey = sessionMap.keys().next().value;
    if (oldestKey === undefined) break;
    sessionMap.delete(oldestKey);
  }
}

function touchLru(session: HarnessSession, now: number): void {
  session.updatedAt = now;
  sessionMap.delete(session.sessionId);
  sessionMap.set(session.sessionId, session);
}

export function getOrCreateHarnessSession(
  sessionId?: string,
  now = Date.now(),
): HarnessSession {
  pruneSessions(now);
  const cleanId = sanitizeSessionId(sessionId);
  if (cleanId) {
    const existing = sessionMap.get(cleanId);
    if (existing && now - existing.updatedAt <= SESSION_TTL_MS) {
      touchLru(existing, now);
      return existing;
    }
  }

  const resolvedId = cleanId || generateSessionId();
  const created: HarnessSession = {
    sessionId: resolvedId,
    createdAt: now,
    updatedAt: now,
    verifiedFacts: {},
    verifiedCalculations: [],
    lastMathAudit: null,
    turnCount: 0,
    cumulativeLlmCalls: 0,
  };
  sessionMap.set(resolvedId, created);
  pruneSessions(now);
  return created;
}

export function recordSessionEvidence(
  sessionId: string,
  evidence: GatheredEvidence,
  now = Date.now(),
): void {
  const session = getOrCreateHarnessSession(sessionId, now);
  const pool = evidence.primaryPool;
  if (!pool) return;

  const key = pool.address || pool.baseSymbol.toUpperCase();
  const existing = session.verifiedFacts[key];
  session.verifiedFacts[key] = {
    poolAddress: pool.address,
    symbol: pool.baseSymbol,
    quoteSymbol: pool.quoteSymbol,
    priceUsd: pool.priceUsd,
    reserveUsd: Math.round(pool.reserveUsd),
    volume24hUsd: Math.round(pool.volume24hUsd),
    baseApr: pool.estimatedBaseApr,
    sigmaAnnualPct: evidence.volatility?.sigmaAnnualPct ?? existing?.sigmaAnnualPct,
    unifiedRiskScore: evidence.risk?.unified.riskScore ?? existing?.unifiedRiskScore,
    tokenProgram: evidence.risk?.onChain.tokenProgram ?? existing?.tokenProgram,
    jupiterImpactPct:
      evidence.jupiter?.quote.jupiterPriceImpactPct ?? existing?.jupiterImpactPct,
    recordedAt: now,
  };

  // Bound per-session facts to 8 most recent pools
  const keys = Object.keys(session.verifiedFacts);
  if (keys.length > 8) {
    keys
      .sort((a, b) => session.verifiedFacts[a].recordedAt - session.verifiedFacts[b].recordedAt)
      .slice(0, keys.length - 8)
      .forEach((k) => delete session.verifiedFacts[k]);
  }
  touchLru(session, now);
}

export function recordSessionCalculation(
  sessionId: string,
  mode: string,
  summary: string,
  keyMetrics: Record<string, number | string>,
  now = Date.now(),
): void {
  const session = getOrCreateHarnessSession(sessionId, now);
  session.verifiedCalculations.push({
    mode,
    summary: summary.slice(0, 220),
    keyMetrics,
    recordedAt: now,
  });
  if (session.verifiedCalculations.length > 8) {
    session.verifiedCalculations = session.verifiedCalculations.slice(-8);
  }
  touchLru(session, now);
}

export function recordSessionAudit(
  sessionId: string,
  audit: GenUiMathAudit | null,
  llmCallsDelta = 0,
  now = Date.now(),
): HarnessSession {
  const session = getOrCreateHarnessSession(sessionId, now);
  session.turnCount += 1;
  session.cumulativeLlmCalls += Math.max(0, Math.round(llmCallsDelta));
  if (audit) {
    session.lastMathAudit = audit;
  }
  touchLru(session, now);
  return session;
}

export function getSessionSummaryPrompt(session: HarnessSession): string {
  const facts = Object.values(session.verifiedFacts);
  const calcs = session.verifiedCalculations;
  if (facts.length === 0 && calcs.length === 0 && !session.lastMathAudit) {
    return "";
  }

  const lines: string[] = [
    `Verified Harness Session (${session.sessionId}, turns=${session.turnCount}):`,
  ];

  if (facts.length > 0) {
    lines.push("Live facts already fetched in this session:");
    for (const f of facts.slice(-4)) {
      const extras = [
        f.sigmaAnnualPct !== undefined ? `σ90d=${f.sigmaAnnualPct}%` : null,
        f.unifiedRiskScore !== undefined ? `risk=${f.unifiedRiskScore}/100` : null,
        f.tokenProgram ? `prog=${f.tokenProgram}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(
        `- ${f.symbol}/${f.quoteSymbol} (${f.poolAddress}): spot=$${f.priceUsd}, TVL=$${f.reserveUsd.toLocaleString("en-US")}, baseApr=${f.baseApr}%${extras ? `, ${extras}` : ""}`,
      );
    }
  }

  if (calcs.length > 0) {
    lines.push("Exact verified quant calculations from this session:");
    for (const c of calcs.slice(-4)) {
      lines.push(`- [${c.mode}] ${c.summary}`);
    }
  }

  if (session.lastMathAudit) {
    lines.push(
      `Last Micro-App AST Audit: verified=${session.lastMathAudit.verified} (${session.lastMathAudit.checksPassed}/${session.lastMathAudit.checksTotal})`,
    );
  }

  return lines.join("\n");
}

export function getHarnessSessionCount(): number {
  return sessionMap.size;
}

export function clearHarnessSessionsForTest(): void {
  sessionMap.clear();
}
