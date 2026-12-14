import { globalSingleton } from "./server-state";

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  nowMs?: number;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSec: number;
  resetAtMs: number;
}

export type PromptGuardResult =
  | { ok: true; value: string }
  | { ok: false; error: string; status: 400; length: number };

interface BucketEntry {
  timestamps: number[];
  lastSeenMs: number;
  windowMs: number;
}

const MAX_BUCKETS = 2_000;
const PRUNE_EVERY_CALLS = 64;

const state = globalSingleton("rateLimit", () => ({
  buckets: new Map<string, BucketEntry>(),
  checksSincePrune: 0,
  warnedMissingProxyTrust: false,
  warnedVercel: false,
}));
const { buckets } = state;

function pruneBuckets(nowMs: number, force = false): void {
  if (!force && state.checksSincePrune < PRUNE_EVERY_CALLS && buckets.size <= MAX_BUCKETS) {
    return;
  }
  state.checksSincePrune = 0;

  for (const [key, entry] of buckets) {
    const cutoff = nowMs - entry.windowMs;
    if (entry.lastSeenMs <= cutoff) {
      buckets.delete(key);
    }
  }

  if (buckets.size > MAX_BUCKETS) {
    // Evict oldest-seen entries to keep memory strictly bounded
    const entries = Array.from(buckets.entries()).sort(
      (a, b) => a[1].lastSeenMs - b[1].lastSeenMs
    );
    const excess = buckets.size - MAX_BUCKETS;
    for (let i = 0; i < excess; i += 1) {
      buckets.delete(entries[i][0]);
    }
  }
}

/**
 * Sliding-window in-memory rate limiter with bounded map pruning.
 */
export function checkRateLimit(
  key: string,
  options: RateLimitOptions
): RateLimitResult {
  const limit = Math.max(1, Math.floor(options.limit));
  const windowMs = Math.max(1_000, Math.floor(options.windowMs));
  const nowMs = options.nowMs ?? Date.now();
  const safeKey = key.trim() || "default";

  state.checksSincePrune += 1;
  pruneBuckets(nowMs);

  const cutoff = nowMs - windowMs;
  const existing = buckets.get(safeKey);
  const activeTimestamps = existing
    ? existing.timestamps.filter((ts) => ts > cutoff)
    : [];

  if (activeTimestamps.length >= limit) {
    const oldest = activeTimestamps[0] ?? nowMs;
    const resetAtMs = oldest + windowMs;
    const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    buckets.set(safeKey, {
      timestamps: activeTimestamps,
      lastSeenMs: nowMs,
      windowMs,
    });
    return {
      ok: false,
      remaining: 0,
      retryAfterSec,
      resetAtMs,
    };
  }

  activeTimestamps.push(nowMs);
  buckets.set(safeKey, {
    timestamps: activeTimestamps,
    lastSeenMs: nowMs,
    windowMs,
  });

  if (buckets.size > MAX_BUCKETS) {
    pruneBuckets(nowMs, true);
  }

  const oldest = activeTimestamps[0] ?? nowMs;
  return {
    ok: true,
    remaining: Math.max(0, limit - activeTimestamps.length),
    retryAfterSec: 0,
    resetAtMs: oldest + windowMs,
  };
}

/**
 * Clears the in-memory sliding-window buckets (intended for tests).
 */
export function resetRateLimitStore(): void {
  buckets.clear();
  state.checksSincePrune = 0;
  resetProxyTrustWarningForTest();
}

/**
 * Exposes current active bucket count (intended for bounded-memory tests).
 */
export function getRateLimitBucketCount(): number {
  return buckets.size;
}

/**
 * Bounded Map insertion helper: refreshes existing keys and evicts the oldest
 * inserted entry when the map reaches `maxSize`, preventing unbounded memory growth.
 */
export function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize = 500
): void {
  const cap = Math.max(1, Math.floor(maxSize));
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= cap) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "localhost") return true;
  if (
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80:")
  ) {
    return true;
  }
  const ipv4 = lower.startsWith("::ffff:") ? lower.slice(7) : lower;
  const octets = ipv4.split(".");
  if (octets.length !== 4) return false;
  const a = Number(octets[0]);
  const b = Number(octets[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return false;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

function sanitizeIpCandidate(raw: string): string | null {
  const cleaned = raw.trim().replace(/^"|"$/g, "");
  if (!cleaned || cleaned.length > 64) return null;
  if (/[\r\n\t\s]/.test(cleaned)) return null;

  // Strip IPv4 :port suffix (e.g. "203.0.113.5:54321" -> "203.0.113.5")
  const ipv4Port = cleaned.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4Port) return ipv4Port[1];

  // Strip bracketed IPv6 :port suffix (e.g. "[2001:db8::1]:443" -> "2001:db8::1")
  const ipv6Bracket = cleaned.match(/^\[([0-9a-fA-F:]+)\](?::\d+)?$/);
  if (ipv6Bracket) return ipv6Bracket[1];

  // Accept valid-looking IPv4 / IPv6 / hex-colon tokens only
  if (/^[0-9a-fA-F:.]+$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export type JsonBodyLimitResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string };

function extractRightmostPublicXff(rawHeader: string | null): string | null {
  if (!rawHeader) return null;
  const candidates: string[] = [];
  for (const part of rawHeader.split(",")) {
    const candidate = sanitizeIpCandidate(part);
    if (candidate) candidates.push(candidate);
  }
  // Walk right-to-left to avoid trusting client-spoofed leftmost X-Forwarded-For entries
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (!isPrivateOrLoopbackIp(candidates[i])) {
      return candidates[i];
    }
  }
  if (candidates.length > 0) {
    return candidates[candidates.length - 1];
  }
  return null;
}

/**
 * Resets the one-time production warnings (intended for tests).
 */
export function resetProxyTrustWarningForTest(): void {
  state.warnedMissingProxyTrust = false;
  state.warnedVercel = false;
}

/**
 * Safely extracts the client IP from reverse-proxy headers without allowing
 * arbitrary header spoofing:
 * - Only trusts `cf-connecting-ip` (or rightmost public XFF hop) when `TRUST_PROXY_PLATFORM === "cloudflare"`.
 * - Only trusts `x-vercel-forwarded-for` / `x-real-ip` (or rightmost public XFF hop) when
 *   `TRUST_PROXY_PLATFORM === "vercel"` or `VERCEL === "1"`.
 * - Auto-detects managed single-proxy container platforms (`K_SERVICE` Cloud Run,
 *   `FLY_APP_NAME` Fly.io, `RENDER` Render, `RAILWAY_ENVIRONMENT` Railway) unless
 *   explicitly disabled via `TRUST_PROXY_PLATFORM=none|false|off`.
 * - Trusts rightmost public `x-forwarded-for` hop (or `x-real-ip`) when `TRUST_PROXY_PLATFORM`
 *   is explicitly configured (e.g. `"proxy"`, `"nginx"`, `"cloudrun"`, `"fly"`).
 * - When no proxy platform is configured or auto-detected, NEVER trusts client-spoofable
 *   forwarding headers — uses `req.ip` if present, otherwise `"127.0.0.1"` (and emits a
 *   one-time warning in production so misconfigured Docker/VPS deployments are caught).
 */
export function getClientIp(
  req: Pick<Request, "headers"> & { ip?: string }
): string {
  if (!state.warnedVercel && process.env.NODE_ENV === "production" && process.env.VERCEL === "1") {
    state.warnedVercel = true;
    console.warn(
      "[rate-limit] Vercel detected. DaNeon requires a single Node process to share sessions, rate limits and budgets across routes."
    );
  }
  const trustPlatform = (process.env.TRUST_PROXY_PLATFORM || "")
    .trim()
    .toLowerCase();
  const isExplicitOptOut =
    trustPlatform === "none" ||
    trustPlatform === "false" ||
    trustPlatform === "off";

  const isVercelEnv = !isExplicitOptOut && process.env.VERCEL === "1";
  const isFlyEnv =
    !isExplicitOptOut && Boolean(process.env.FLY_APP_NAME?.trim());
  const isManagedContainerProxy =
    !isExplicitOptOut &&
    Boolean(
      process.env.K_SERVICE?.trim() ||
        process.env.RENDER?.trim() ||
        process.env.RAILWAY_ENVIRONMENT?.trim()
    );

  let hasTrustedProxy = false;

  if (trustPlatform === "cloudflare") {
    hasTrustedProxy = true;
    const cfIp = req.headers.get("cf-connecting-ip");
    if (cfIp) {
      const candidate = sanitizeIpCandidate(cfIp);
      if (candidate) return candidate;
    }
    const xffIp = extractRightmostPublicXff(req.headers.get("x-forwarded-for"));
    if (xffIp) return xffIp;
  } else if (trustPlatform === "vercel" || isVercelEnv) {
    hasTrustedProxy = true;
    const vercelIp = extractRightmostPublicXff(
      req.headers.get("x-vercel-forwarded-for")
    );
    if (vercelIp) return vercelIp;

    const realIp = req.headers.get("x-real-ip");
    if (realIp) {
      const candidate = sanitizeIpCandidate(realIp);
      if (candidate) return candidate;
    }
    const xffIp = extractRightmostPublicXff(req.headers.get("x-forwarded-for"));
    if (xffIp) return xffIp;
  } else if (trustPlatform === "fly" || isFlyEnv) {
    hasTrustedProxy = true;
    const flyIp = req.headers.get("fly-client-ip");
    if (flyIp) {
      const candidate = sanitizeIpCandidate(flyIp);
      if (candidate) return candidate;
    }
    const xffIp = extractRightmostPublicXff(req.headers.get("x-forwarded-for"));
    if (xffIp) return xffIp;

    const realIp = req.headers.get("x-real-ip");
    if (realIp) {
      const candidate = sanitizeIpCandidate(realIp);
      if (candidate) return candidate;
    }
  } else if (
    (trustPlatform.length > 0 && !isExplicitOptOut) ||
    isManagedContainerProxy
  ) {
    hasTrustedProxy = true;
    const xffIp = extractRightmostPublicXff(req.headers.get("x-forwarded-for"));
    if (xffIp) return xffIp;

    const realIp = req.headers.get("x-real-ip");
    if (realIp) {
      const candidate = sanitizeIpCandidate(realIp);
      if (candidate) return candidate;
    }
  }

  if (typeof req.ip === "string" && req.ip.trim()) {
    const directPeer = sanitizeIpCandidate(req.ip);
    if (directPeer) return directPeer;
  }

  if (
    !state.warnedMissingProxyTrust &&
    process.env.NODE_ENV === "production" &&
    !hasTrustedProxy &&
    !isExplicitOptOut
  ) {
    state.warnedMissingProxyTrust = true;
    console.warn(
      "[rate-limit] TRUST_PROXY_PLATFORM is unset and no managed proxy platform (Vercel/Cloud Run/Fly/Render/Railway) was detected while req.ip is absent; all clients will share the 127.0.0.1 rate-limit bucket. Set TRUST_PROXY_PLATFORM=proxy (or cloudflare/vercel) when running behind a reverse proxy."
    );
  }

  return "127.0.0.1";
}

function formatByteLimitLabel(maxBytes: number): string {
  if (maxBytes >= 1024 && maxBytes % 1024 === 0) {
    return `${maxBytes / 1024}KB`;
  }
  return `${maxBytes} bytes`;
}

/**
 * Reads and parses a JSON request body while strictly enforcing a UTF-8 byte cap
 * across both the declared `content-length` header and the actual streamed/decoded body.
 */
export async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<JsonBodyLimitResult> {
  const safeLimit = Math.max(1, Math.floor(maxBytes));
  const limitLabel = formatByteLimitLabel(safeLimit);

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > safeLimit) {
      return {
        ok: false,
        status: 413,
        error: `Request payload exceeds ${limitLabel} limit`,
      };
    }
  }

  let rawText: string;
  try {
    if (request.body && typeof request.body.getReader === "function") {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > safeLimit) {
              await reader.cancel().catch(() => {});
              return {
                ok: false,
                status: 413,
                error: `Request payload exceeds ${limitLabel} limit`,
              };
            }
            chunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      rawText = Buffer.concat(chunks, totalBytes).toString("utf8");
    } else {
      rawText = await request.text();
    }
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Unable to read request body",
    };
  }

  if (Buffer.byteLength(rawText, "utf8") > safeLimit) {
    return {
      ok: false,
      status: 413,
      error: `Request payload exceeds ${limitLabel} limit`,
    };
  }

  try {
    const data: unknown = JSON.parse(rawText);
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Invalid JSON request body",
    };
  }
}

/**
 * Guards user prompt inputs before hitting expensive LLM or RPC handlers.
 */
export function validatePromptLength(
  raw: unknown,
  maxLength = 2_000
): PromptGuardResult {
  const trimmed = typeof raw === "string" ? raw.trim() : String(raw ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Prompt is required",
      status: 400,
      length: 0,
    };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `Prompt exceeds maximum length of ${maxLength} characters`,
      status: 400,
      length: trimmed.length,
    };
  }
  return {
    ok: true,
    value: trimmed,
  };
}
