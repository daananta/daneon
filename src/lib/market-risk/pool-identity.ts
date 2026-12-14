import { isValidSolanaPubkey } from "../solana-wallet-client";

interface Included {
  id?: string;
  type?: string;
  attributes?: { address?: string };
}

type PoolRecord = {
  id?: string;
  attributes?: { address?: string };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
  };
};

/** A duplicate included id cannot safely be resolved by insertion order. */
export function includedById<T extends Included>(rows: T[] = []) {
  const map = new Map<string, T | null>();
  for (const row of rows) {
    if (row?.id) map.set(row.id, map.has(row.id) ? null : row);
  }
  return map;
}

function solanaId(id: string | undefined) {
  if (typeof id !== "string" || !id.startsWith("solana_")) return null;
  const key = id.slice(7);
  return key.trim() === key && isValidSolanaPubkey(key) ? key : null;
}

export function solanaPoolIdentity(pool: PoolRecord, included: ReadonlyMap<string, Included | null>) {
  const address = pool.attributes?.address;
  if (!address || !isValidSolanaPubkey(address) || address !== address.trim() ||
      (pool.id !== undefined && solanaId(pool.id) !== address)) return null;
  function mint(id: string | undefined) {
    const key = solanaId(id);
    if (!id || !key) return null;
    const row = included.get(id);
    if (row === null || (row?.type !== undefined && row.type !== "token") ||
        (row?.attributes?.address !== undefined && row.attributes.address !== key)) return null;
    return key;
  }
  const baseMint = mint(pool.relationships?.base_token?.data?.id);
  const quoteMint = mint(pool.relationships?.quote_token?.data?.id);
  if (!baseMint || !quoteMint || baseMint === quoteMint) return null;
  return { address, baseMint, quoteMint };
}
