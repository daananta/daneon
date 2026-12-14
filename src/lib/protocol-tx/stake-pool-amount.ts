// SPL Stake Pool state.rs and processor.rs: floor issuance/redemption, ceil fees.
// The DepositSol instruction in jito.ts uses the recipient's own referral ATA.
type PoolAmount = { toString(): string };
type Fee = { numerator: PoolAmount; denominator: PoolAmount };
type Pool = {
  totalLamports: PoolAmount;
  poolTokenSupply: PoolAmount;
  solDepositFee: Fee;
  solWithdrawalFee: Fee;
  solReferralFee: number;
};

function applyFee(amount: bigint, fee: Fee): bigint {
  const n = BigInt(fee.numerator.toString());
  const d = BigInt(fee.denominator.toString());
  if (n < BigInt(0) || d < n) throw new Error("Invalid stake pool fee");
  return d === BigInt(0) ? BigInt(0) : (amount * n + d - BigInt(1)) / d;
}

/** Native SOL and jitoSOL are both denominated in 1e-9 base units. */
export function stakePoolOutput(pool: Pool, input: number, action: "stake" | "unstake"): number {
  const total = BigInt(pool.totalLamports.toString());
  const supply = BigInt(pool.poolTokenSupply.toString());
  if (!Number.isSafeInteger(input) || input <= 0 || total <= BigInt(0) || supply <= BigInt(0)) {
    throw new Error("Missing stake pool exchange rate or invalid amount");
  }
  const units = BigInt(input);
  let output: bigint;
  if (action === "stake") {
    const gross = units * supply / total;
    const fee = applyFee(gross, pool.solDepositFee);
    const referral = pool.solReferralFee;
    if (!Number.isInteger(referral) || referral < 0 || referral > 100 || fee >= gross) {
      throw new Error("Invalid referral fee or deposit too small");
    }
    output = gross - fee + fee * BigInt(referral) / BigInt(100);
  } else {
    const net = units - applyFee(units, pool.solWithdrawalFee);
    output = net * total / supply;
  }
  if (output <= BigInt(0) || output > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Stake pool output outside Demo precision");
  }
  return Number(output);
}
