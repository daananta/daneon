import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { globalSingleton } from "@/lib/server-state";
import type { GenUiMathAudit } from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";

export const MAX_SESSIONS = 200;
export const MAX_SESSIONS_PER_CLIENT = 32;
export const SESSION_TTL_MS = 30 * 60_000;

const DEFAULT_CLIENT_SCOPE = "local";

export interface VerifiedPoolFact {
  poolAddress: string;
  symbol: string;
  quoteSymbol: string;
  priceUsd: number;
  reserveUsd: number;
  volume24hUsd: number | null;
  baseApr: number | null;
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

export type Clarification =
  | { kind: "size"; topic: "liquidity" | "exit"; symbol?: string }
  | { kind: "capital"; amount: number; symbol: string };

export interface HarnessSession {
  pending?: Clarification & { chart: string; at: number };
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  verifiedFacts: Record<string, VerifiedPoolFact>;
  verifiedCalculations: VerifiedCalculationRecord[];
  lastMathAudit: GenUiMathAudit | null;
  turnCount: number;
  cumulativeLlmCalls: number;
}

interface StoredSessionEntry {
  scope: string;
  session: HarnessSession;
}

const { sessionMap, clientScopeStorage } = globalSingleton("harnessSessions", () => ({
  sessionMap: new Map<string, StoredSessionEntry>(),
  clientScopeStorage: new AsyncLocalStorage<string>(),
}));

/**
 * Derives a compact, non-reversible client scope key from a client IP so
 * session IDs are strictly isolated per client without exposing raw IPs.
 */
export function hashClientKey(clientIp: string): string {
  const normalized = (clientIp || "").trim() || "127.0.0.1";
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function normalizeClientScope(rawScope?: string): string {
  if (typeof rawScope === "string") {
    const cleaned = rawScope.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    if (cleaned.length > 0) return cleaned;
  }
  const activeStoreScope = clientScopeStorage.getStore();
  if (activeStoreScope) return activeStoreScope;
  return DEFAULT_CLIENT_SCOPE;
}

function buildScopedMapKey(scope: string, sessionId: string): string {
  return `${scope}:${sessionId}`;
}

/**
 * Executes `fn` with an active per-client session scope bound via AsyncLocalStorage,
 * ensuring all nested harness reads/writes (evidence, calculations, audits) stay
 * isolated to that client even across async hops.
 */
export function runWithSessionClientScope<T>(
  clientScope: string,
  fn: () => T,
): T {
  const normalized = normalizeClientScope(clientScope);
  return clientScopeStorage.run(normalized, fn);
}

function generateSessionId(): string {
  return `ses_${randomBytes(16).toString("hex")}`;
}

function sanitizeSessionId(raw?: string): string {
  return typeof raw === "string" && /^ses_[a-f0-9]{32}$/.test(raw) ? raw : "";
}

function pruneSessions(now: number, activeScope?: string): void {
  for (const [key, entry] of sessionMap.entries()) {
    if (now - entry.session.updatedAt > SESSION_TTL_MS) {
      sessionMap.delete(key);
    }
  }

  // Enforce per-client cap BEFORE touching other clients' sessions so a single
  // client cannot perform a global eviction DoS against unrelated users.
  if (activeScope && activeScope !== DEFAULT_CLIENT_SCOPE) {
    const clientKeys: string[] = [];
    for (const [key, entry] of sessionMap.entries()) {
      if (entry.scope === activeScope) {
        clientKeys.push(key);
      }
    }
    let excess = clientKeys.length - MAX_SESSIONS_PER_CLIENT;
    let idx = 0;
    while (excess > 0 && idx < clientKeys.length) {
      sessionMap.delete(clientKeys[idx]);
      idx += 1;
      excess -= 1;
    }
  }

  while (sessionMap.size > MAX_SESSIONS) {
    const oldestKey = sessionMap.keys().next().value;
    if (oldestKey === undefined) break;
    sessionMap.delete(oldestKey);
  }
}

function touchLru(
  internalKey: string,
  entry: StoredSessionEntry,
  now: number,
): void {
  entry.session.updatedAt = now;
  sessionMap.delete(internalKey);
  sessionMap.set(internalKey, entry);
}

export function getOrCreateHarnessSession(
  sessionId?: string,
  nowOrClientScope: number | string = Date.now(),
  clientScope?: string,
): HarnessSession {
  const now =
    typeof nowOrClientScope === "number" && Number.isFinite(nowOrClientScope)
      ? nowOrClientScope
      : Date.now();
  const explicitScope =
    typeof nowOrClientScope === "string" ? nowOrClientScope : clientScope;
  const resolvedScope = normalizeClientScope(explicitScope);

  pruneSessions(now, resolvedScope);
  const cleanId = sanitizeSessionId(sessionId);
  if (cleanId) {
    const existingKey = buildScopedMapKey(resolvedScope, cleanId);
    const existing = sessionMap.get(existingKey);
    if (existing && now - existing.session.updatedAt <= SESSION_TTL_MS) {
      touchLru(existingKey, existing, now);
      return existing.session;
    }
  }

  // Only an existing entry in this client scope can resume a session.
  const resolvedId = generateSessionId();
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
  const internalKey = buildScopedMapKey(resolvedScope, resolvedId);
  sessionMap.set(internalKey, { scope: resolvedScope, session: created });
  pruneSessions(now, resolvedScope);
  return created;
}

export const getOrCreateSession = getOrCreateHarnessSession;

export function recordSessionEvidence(
  sessionId: string,
  evidence: GatheredEvidence,
  now = Date.now(),
  clientScope?: string,
): void {
  const resolvedScope = normalizeClientScope(clientScope);
  const session = getOrCreateHarnessSession(sessionId, now, resolvedScope);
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
    volume24hUsd: pool.volume24hUsd == null ? null : Math.round(pool.volume24hUsd),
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
  const internalKey = buildScopedMapKey(resolvedScope, session.sessionId);
  const stored = sessionMap.get(internalKey);
  if (stored) {
    touchLru(internalKey, stored, now);
  }
}

export function recordSessionCalculation(
  sessionId: string,
  mode: string,
  summary: string,
  keyMetrics: Record<string, number | string>,
  now = Date.now(),
  clientScope?: string,
): void {
  const resolvedScope = normalizeClientScope(clientScope);
  const session = getOrCreateHarnessSession(sessionId, now, resolvedScope);
  session.verifiedCalculations.push({
    mode,
    summary: summary.slice(0, 220),
    keyMetrics,
    recordedAt: now,
  });
  if (session.verifiedCalculations.length > 8) {
    session.verifiedCalculations = session.verifiedCalculations.slice(-8);
  }
  const internalKey = buildScopedMapKey(resolvedScope, session.sessionId);
  const stored = sessionMap.get(internalKey);
  if (stored) {
    touchLru(internalKey, stored, now);
  }
}

export function recordSessionAudit(
  sessionId: string,
  audit: GenUiMathAudit | null,
  llmCallsDelta = 0,
  now = Date.now(),
  clientScope?: string,
): HarnessSession {
  const resolvedScope = normalizeClientScope(clientScope);
  const session = getOrCreateHarnessSession(sessionId, now, resolvedScope);
  session.turnCount += 1;
  session.cumulativeLlmCalls += Math.max(0, Math.round(llmCallsDelta));
  if (audit) {
    session.lastMathAudit = audit;
  }
  const internalKey = buildScopedMapKey(resolvedScope, session.sessionId);
  const stored = sessionMap.get(internalKey);
  if (stored) {
    touchLru(internalKey, stored, now);
  }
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
        f.tokenProgram ? `prog=${f.tokenProgram}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(
        `- ${f.symbol}/${f.quoteSymbol} (${f.poolAddress}): spot=$${f.priceUsd}, TVL=$${f.reserveUsd.toLocaleString("en-US")}, baseApr=${f.baseApr == null ? "unavailable" : f.baseApr + "%"}${extras ? `, ${extras}` : ""}`,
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
