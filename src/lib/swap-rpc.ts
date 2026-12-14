// Server-side checks on the same node that simulated the unsigned swap.
// This detects a wrong cluster or stale node. It cannot authenticate a dishonest RPC.
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export type SigningWindow = {
  lastValidBlockHeight: number;
  wrappedSolAccount?: string;
};

export async function checkSigningWindow(
  url: string, slot: number, order: SigningWindow, signal: AbortSignal,
) {
  const read = async (method: "getBlockHeight" | "getAccountInfo" | "getGenesisHash", params: unknown[]) => {
    const response = await fetch(url, {
      method: "POST", redirect: "error", cache: "no-store", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!response.ok) throw new Error("RPC signing checks unavailable");
    const json = await response.json();
    if (json?.error || json?.id !== 1 || json.jsonrpc !== "2.0" || json.result == null) {
      throw new Error("Incomplete RPC signing evidence");
    }
    return json.result;
  };
  const context = { commitment: "processed", minContextSlot: slot };
  const [genesis, height, wrapped] = await Promise.all([
    read("getGenesisHash", []),
    read("getBlockHeight", [context]),
    order.wrappedSolAccount && read("getAccountInfo", [
      order.wrappedSolAccount, { ...context, encoding: "base64", dataSlice: { offset: 0, length: 0 } },
    ]),
  ]);
  if (genesis !== MAINNET_GENESIS) throw new Error("RPC cluster is not Solana Mainnet");
  if (!Number.isSafeInteger(height) || height <= 0) throw new Error("Invalid block height");
  if (order.wrappedSolAccount) {
    if (!Number.isSafeInteger(wrapped?.context?.slot) || wrapped.context.slot < slot ||
        wrapped.value === undefined) throw new Error("Missing WSOL account evidence");
    // The transaction would close this account and unwrap unrelated funds.
    if (wrapped.value !== null) return { error: "Existing WSOL account would be closed", height };
  }
  return { height, error: null };
}
