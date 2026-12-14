const PRO_BASE = "https://pro-api.coingecko.com/api/v3/";
const RECHECK_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const RECOVERY_MS = 15 * 60_000;
const REST_COST = 10; // Integer tenths of a credit. A WebSocket response costs one tenth.
const RESERVE_PERCENT = 30;

async function readUsage(): Promise<unknown> {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key) throw new Error("CoinGecko key unavailable");
  const response = await fetch(PRO_BASE + "key", {
    headers: { "x-cg-pro-api-key": key, Accept: "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error("CoinGecko usage unavailable");
  return response.json();
}

function nonnegative(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

// The account totals cover ALL keys. Per-key limits, when present, can only reduce capacity.
function usageSnapshot(raw: unknown) {
  const usage = raw as Record<string, unknown> | null;
  const limit = usage?.monthly_call_credit;
  const left = usage?.current_remaining_monthly_calls;
  const used = usage?.current_total_monthly_calls;
  if (!nonnegative(limit) || !Number.isSafeInteger(limit) || limit === 0 ||
      !nonnegative(left) || left > limit || !nonnegative(used)) {
    throw new Error("Invalid CoinGecko usage");
  }
  const reserve = Math.ceil(limit * RESERVE_PERCENT / 100);
  // Stop early to allow for usage reporting lag, checks on cold starts and in-flight responses.
  const buffer = Math.max(10, Math.ceil(limit / 500));
  let available = Math.min(left, limit - used) - reserve - buffer;
  const keyLimit = usage?.api_key_monthly_call_credit;
  const keyUsed = usage?.api_key_current_total_monthly_calls;
  if (keyLimit != null || keyUsed != null) {
    if (!nonnegative(keyLimit) || !nonnegative(keyUsed)) throw new Error("Invalid key usage");
    available = Math.min(available, keyLimit - keyUsed);
  }
  return { limit, used, credits: Math.max(0, Math.floor(available)) };
}

export function spendableCredits(raw: unknown): number {
  return usageSnapshot(raw).credits;
}

function dailyLimit() {
  const raw = process.env.COINGECKO_WS_DAILY_CREDITS?.trim();
  if (!raw) return 3000;
  return /^\d{1,7}$/.test(raw) ? Number(raw) : 0;
}

export class CoinGeckoBudget {
  private nextRead = 0;
  private month = "";
  private lastObservedUsed: number | null = null;
  private lastObservedLimit: number | null = null;
  private balance = Infinity;
  private spentSinceRead = 0;
  private verified = false;
  private pending?: Promise<void>;
  private day = -1;
  private frames = 0;

  constructor(private readonly usage = readUsage, private readonly daily = dailyLimit()) {}

  private async refresh(month: string) {
    try {
      const { used, limit, credits } = usageSnapshot(await this.usage());
      const allowance = credits * REST_COST;
      // Billing anniversaries need not fall on the first of a calendar month.
      // Otherwise a lagging report must not refund a locally reserved burst.
      const reset = this.month !== month ||
        (this.lastObservedUsed !== null && used < this.lastObservedUsed) ||
        (this.lastObservedLimit !== null && limit > this.lastObservedLimit);
      const carried = reset ? Infinity : this.balance;
      this.balance = Math.max(0, Math.min(carried, allowance) - REST_COST);
      this.month = month;
      this.lastObservedUsed = used;
      this.lastObservedLimit = limit;
      this.spentSinceRead = 0;
      this.verified = true;
      this.nextRead = Date.now() + (this.balance < REST_COST ? RECOVERY_MS : RECHECK_MS);
    } catch {
      // No verified allowance means public data only. Count the probe even on a timeout.
      this.balance = Math.max(0, this.balance - REST_COST);
      this.verified = false;
      this.nextRead = Date.now() + (this.balance < REST_COST ? RECOVERY_MS : RETRY_MS);
    }
  }

  private async ready() {
    const now = Date.now();
    const month = new Date(now).toISOString().slice(0, 7);
    if (this.month === month && this.balance < REST_COST && now < this.nextRead) return false;
    if (!this.verified && now < this.nextRead) return false;
    if (now >= this.nextRead || month !== this.month || this.spentSinceRead >= 250 * REST_COST) {
      this.pending ??= this.refresh(month).finally(() => { this.pending = undefined; });
      await this.pending;
    }
    return this.verified && this.month === month && this.balance >= REST_COST;
  }

  private debit(cost: number) {
    const previous = this.balance;
    this.balance -= cost;
    this.spentSinceRead += cost;
    if (previous >= REST_COST && this.balance < REST_COST) this.nextRead = Date.now() + RECOVERY_MS;
  }

  async reserveRequest() {
    // Recheck and debit synchronously after the shared probe, before issuing any network I/O.
    if (!await this.ready() || this.balance < REST_COST) return false;
    this.debit(REST_COST);
    return true;
  }

  private hasDailyCapacity() {
    const day = Math.floor(Date.now() / 86_400_000);
    if (this.day !== day) {
      this.day = day;
      this.frames = 0;
    }
    return this.frames < this.daily * REST_COST;
  }

  async canStream() {
    return this.hasDailyCapacity() && await this.ready() && this.hasDailyCapacity();
  }

  // Charge upstream messages once, including control frames, before parsing or fan-out.
  recordFrame() {
    if (!this.hasDailyCapacity()) return false;
    this.frames += 1;
    this.debit(1);
    return this.verified && this.balance >= REST_COST && this.hasDailyCapacity();
  }
}

// Next can load separate copies of this module for different routes in one Node process.
const runtime = globalThis as typeof globalThis & { __daNeonBudget?: CoinGeckoBudget };
export function coinGeckoBudget() {
  return runtime.__daNeonBudget ??= new CoinGeckoBudget();
}

export async function fetchWithCoinGeckoBudget(url: string, init: RequestInit) {
  const pro = url.startsWith(PRO_BASE);
  const key = new Headers(init.headers).get("x-cg-pro-api-key");
  if (!key && !pro) return fetch(url, { ...init, redirect: "error" });
  if (!pro || !key || key !== process.env.COINGECKO_API_KEY?.trim()) {
    throw new Error("Invalid CoinGecko destination or credentials");
  }
  init.signal?.throwIfAborted();
  if (!await coinGeckoBudget().reserveRequest()) throw new Error("CoinGecko Pro budget unavailable");
  init.signal?.throwIfAborted();
  return fetch(url, { ...init, redirect: "error" });
}
