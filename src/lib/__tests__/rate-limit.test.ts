import { beforeEach, describe, expect, it } from "vitest";
import {
  checkRateLimit,
  getClientIp,
  getRateLimitBucketCount,
  readJsonBodyWithLimit,
  resetRateLimitStore,
  validatePromptLength,
} from "../rate-limit";

describe("rate-limit sliding-window limiter", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("allows requests under the limit and decrements remaining count", () => {
    const opts = { limit: 3, windowMs: 60_000, nowMs: 1_000_000 };

    const r1 = checkRateLimit("ip:1.2.3.4", opts);
    expect(r1.ok).toBe(true);
    expect(r1.remaining).toBe(2);
    expect(r1.retryAfterSec).toBe(0);

    const r2 = checkRateLimit("ip:1.2.3.4", { ...opts, nowMs: 1_005_000 });
    expect(r2.ok).toBe(true);
    expect(r2.remaining).toBe(1);

    const r3 = checkRateLimit("ip:1.2.3.4", { ...opts, nowMs: 1_010_000 });
    expect(r3.ok).toBe(true);
    expect(r3.remaining).toBe(0);
  });

  it("blocks requests over the limit and reports accurate retryAfterSec", () => {
    const base = 2_000_000;
    const opts = { limit: 2, windowMs: 30_000 };

    expect(checkRateLimit("ip:5.6.7.8", { ...opts, nowMs: base }).ok).toBe(true);
    expect(checkRateLimit("ip:5.6.7.8", { ...opts, nowMs: base + 5_000 }).ok).toBe(true);

    const blocked = checkRateLimit("ip:5.6.7.8", { ...opts, nowMs: base + 10_000 });
    expect(blocked.ok).toBe(false);
    expect(blocked.remaining).toBe(0);
    // Oldest timestamp at `base` expires at `base + 30_000`, so 20s remain from `base + 10_000`
    expect(blocked.retryAfterSec).toBe(20);
  });

  it("resets smoothly as older timestamps slide out of the window", () => {
    const base = 3_000_000;
    const opts = { limit: 2, windowMs: 10_000 };

    expect(checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base }).ok).toBe(true);
    expect(checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base + 4_000 }).ok).toBe(true);
    expect(checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base + 9_000 }).ok).toBe(false);

    // At base + 10_001, first timestamp expired, freeing 1 slot
    const recoveredOne = checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base + 10_001 });
    expect(recoveredOne.ok).toBe(true);
    expect(recoveredOne.remaining).toBe(0);

    // Next immediate call is blocked again until base + 14_000
    const blockedAgain = checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base + 10_500 });
    expect(blockedAgain.ok).toBe(false);
    expect(blockedAgain.retryAfterSec).toBe(4);

    // Full expiry restores full quota
    const fullReset = checkRateLimit("ip:9.9.9.9", { ...opts, nowMs: base + 30_000 });
    expect(fullReset.ok).toBe(true);
    expect(fullReset.remaining).toBe(1);
  });

  it("isolates separate IP buckets independently", () => {
    const opts = { limit: 1, windowMs: 60_000, nowMs: 4_000_000 };

    expect(checkRateLimit("plan:10.0.0.1", opts).ok).toBe(true);
    expect(checkRateLimit("plan:10.0.0.1", opts).ok).toBe(false);

    const otherIp = checkRateLimit("plan:10.0.0.2", opts);
    expect(otherIp.ok).toBe(true);
    expect(otherIp.remaining).toBe(0);
  });

  it("keeps the internal bucket map bounded under high key churn", () => {
    const base = 5_000_000;
    for (let i = 0; i < 2_250; i += 1) {
      checkRateLimit(`flood:${i}`, {
        limit: 5,
        windowMs: 60_000,
        nowMs: base + i,
      });
    }
    expect(getRateLimitBucketCount()).toBeLessThanOrEqual(2_000);
  });
});

describe("getClientIp, readJsonBodyWithLimit & validatePromptLength helpers", () => {
  it("ignores spoofable proxy headers when TRUST_PROXY_PLATFORM is unset, and parses trusted headers + skips CGNAT when configured", () => {
    const prevPlatform = process.env.TRUST_PROXY_PLATFORM;
    const prevVercel = process.env.VERCEL;
    delete process.env.TRUST_PROXY_PLATFORM;
    delete process.env.VERCEL;

    try {
      // Spoofed CF / x-real-ip / x-forwarded-for headers MUST ALL be ignored when TRUST_PROXY_PLATFORM is unset
      const reqSpoofed = {
        headers: new Headers({
          "cf-connecting-ip": "1.2.3.4",
          "x-real-ip": "198.51.100.10",
          "x-forwarded-for": "203.0.113.42:51234, 100.64.12.8, 10.0.0.1",
        }),
      };
      expect(getClientIp(reqSpoofed)).toBe("127.0.0.1");

      // Direct peer req.ip is used when present and TRUST_PROXY_PLATFORM is unset
      expect(getClientIp({ ...reqSpoofed, ip: "198.51.100.77" })).toBe("198.51.100.77");

      const reqIpv6 = {
        headers: new Headers({
          "x-forwarded-for": "[2001:db8::1]:443",
        }),
      };
      expect(getClientIp(reqIpv6)).toBe("127.0.0.1");

      const reqNone = { headers: new Headers() };
      expect(getClientIp(reqNone)).toBe("127.0.0.1");

      // Under TRUST_PROXY_PLATFORM=proxy, rightmost non-private/non-CGNAT XFF hop is trusted
      process.env.TRUST_PROXY_PLATFORM = "proxy";
      expect(getClientIp(reqSpoofed)).toBe("203.0.113.42");
      expect(getClientIp(reqIpv6)).toBe("2001:db8::1");

      // Under TRUST_PROXY_PLATFORM=cloudflare, cf-connecting-ip IS trusted
      process.env.TRUST_PROXY_PLATFORM = "cloudflare";
      expect(getClientIp(reqSpoofed)).toBe("1.2.3.4");

      // Under TRUST_PROXY_PLATFORM=vercel, x-real-ip IS trusted
      process.env.TRUST_PROXY_PLATFORM = "vercel";
      expect(getClientIp(reqSpoofed)).toBe("198.51.100.10");
    } finally {
      if (prevPlatform === undefined) delete process.env.TRUST_PROXY_PLATFORM;
      else process.env.TRUST_PROXY_PLATFORM = prevPlatform;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it("enforces POST JSON byte size limits via readJsonBodyWithLimit", async () => {
    const okReq = new Request("http://localhost/api/test", {
      method: "POST",
      body: JSON.stringify({ hello: "world" }),
      headers: { "content-type": "application/json" },
    });
    const okRes = await readJsonBodyWithLimit(okReq, 1024);
    expect(okRes.ok).toBe(true);

    const bigReq = new Request("http://localhost/api/test", {
      method: "POST",
      body: JSON.stringify({ payload: "x".repeat(2048) }),
      headers: { "content-type": "application/json" },
    });
    const bigRes = await readJsonBodyWithLimit(bigReq, 512);
    expect(bigRes.ok).toBe(false);
    if (!bigRes.ok) expect(bigRes.status).toBe(413);
  });

  it("enforces non-empty and <= 2000 character prompt length guard", () => {
    const empty = validatePromptLength("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.status).toBe(400);

    const exactBoundary = validatePromptLength("a".repeat(2_000));
    expect(exactBoundary.ok).toBe(true);

    const tooLong = validatePromptLength("a".repeat(2_001));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.status).toBe(400);
      expect(tooLong.length).toBe(2_001);
    }
  });
});
