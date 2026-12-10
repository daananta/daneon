export * from "./types";
export * from "./rpc";
export * from "./jupiter";
export * from "./jito";
export * from "./kamino";
export * from "./clmm";

import { buildMeteoraProtocolTx, buildOrcaProtocolTx, buildRaydiumProtocolTx } from "./clmm";
import { buildJitoProtocolTx } from "./jito";
import { buildJupiterProtocolTx } from "./jupiter";
import { buildKaminoProtocolTx } from "./kamino";
import type { ProtocolTxRequest, ProtocolTxResponse } from "./types";

/**
 * Unified server-side Solana Mainnet transaction builder & real CPI simulator
 * across all 6 supported execution protocols.
 */
export async function buildProtocolTransaction(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  switch (req.protocol) {
    case "jupiter":
      return buildJupiterProtocolTx(req);
    case "jito":
      return buildJitoProtocolTx(req);
    case "kamino":
      return buildKaminoProtocolTx(req);
    case "orca":
      return buildOrcaProtocolTx(req);
    case "raydium":
      return buildRaydiumProtocolTx(req);
    case "meteora":
      return buildMeteoraProtocolTx(req);
  }
}
