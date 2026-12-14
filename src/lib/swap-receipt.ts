import { getBase58Decoder, getBase58Encoder } from "@solana/kit";
import type { VersionedMessage } from "@solana/web3.js";
import { positiveAtoms, swapMessageHash } from "./swap-intent";
import { SOL_MINT, TOKEN_PROGRAM_ID } from "./solana-onchain";
import { decodeSwapTransaction, wrappedSolAccount } from "./verify-swap-transaction";
import { PROTOCOL_PROGRAM_IDS } from "./protocol-simulate";

export type SwapReceipt = {
  spentRaw: string;
  receivedRaw: string;
  inputDecimals: number;
  outputDecimals: number;
  feeLamports: number | null;
  unitsConsumed: number | null;
};

type Balance = {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
};

type Meta = {
  err: unknown;
  fee: number;
  computeUnitsConsumed?: number;
  preTokenBalances?: Balance[];
  postTokenBalances?: Balance[];
  preBalances?: number[];
  postBalances?: number[];
  innerInstructions?: {
    index: number;
    instructions: { programIdIndex: number; accounts: number[]; data: string }[];
  }[];
};

type RpcTransaction = {
  slot: number;
  transaction: {
    signatures: string[];
    message: { accountKeys: { pubkey: string; signer: boolean }[] };
  };
  meta: Meta | null;
};

export type ReceiptRequest = {
  wallet: string;
  signature: string;
  inputMint: string;
  outputMint: string;
  slot: number;
  messageHash?: string;
};

const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// An ephemeral WSOL account must open and close in this transaction. Cross-check
// Jupiter's token transfers against the payer delta plus fees and owner ATA rent.
function nativeChange(meta: Meta, req: ReceiptRequest, message: VersionedMessage, owned: Set<number>) {
  const keys = message.staticAccountKeys.map(k => k.toBase58());
  const wsol = keys.indexOf(wrappedSolAccount(req.wallet));
  const { preBalances: pre, postBalances: post } = meta;
  if (wsol < 1 || message.addressTableLookups.length || !pre || !post ||
      pre.length !== keys.length || post.length !== keys.length || pre[wsol] !== 0 ||
      post[wsol] !== 0 || owned.has(wsol) || !nonnegative(pre[0]) || !nonnegative(post[0])) return null;
  const instructions = message.compiledInstructions;
  const route = instructions.findIndex(ix => keys[ix.programIdIndex] === PROTOCOL_PROGRAM_IDS.jupiter.programId);
  const closed = instructions.some((ix, i) => i > route && keys[ix.programIdIndex] === TOKEN_PROGRAM_ID &&
    ix.data.length === 1 && ix.data[0] === 9 && ix.accountKeyIndexes.join(",") === wsol + ",0,0");
  const groups = meta.innerInstructions?.filter(g => g.index === route);
  if (!closed || route < 0 || groups?.length !== 1) return null;
  let transfers = BigInt(0);
  for (const ix of groups[0].instructions) {
    if (keys[ix.programIdIndex] !== TOKEN_PROGRAM_ID || !ix.accounts.includes(wsol)) continue;
    const data = getBase58Encoder().encode(ix.data);
    const checked = data[0] === 12 && data.length === 10 && data[9] === 9 && keys[ix.accounts[1]] === SOL_MINT;
    if (!checked && !(data[0] === 3 && data.length === 9)) return null;
    const source = ix.accounts[0], destination = ix.accounts[checked ? 2 : 1];
    if ((source === wsol) === (destination === wsol)) return null;
    const amount = new DataView(data.buffer, data.byteOffset, data.length).getBigUint64(1, true);
    transfers += source === wsol ? -amount : amount;
  }
  let delta = BigInt(post[0]) - BigInt(pre[0]) + BigInt(meta.fee);
  for (const i of owned) {
    if (!nonnegative(pre[i]) || !nonnegative(post[i])) return null;
    delta += BigInt(post[i]) - BigInt(pre[i]);
  }
  return transfers === delta ? { delta, decimals: 9 } : null;
}

export function readSwapReceipt(tx: RpcTransaction | null, req: ReceiptRequest, wire?: VersionedMessage): SwapReceipt | null {
  if (!tx || tx.slot !== req.slot || !nonnegative(tx.slot) || !tx.slot || tx.meta?.err !== null ||
      !nonnegative(tx.meta.fee) || tx.transaction?.signatures?.[0] !== req.signature ||
      req.inputMint === req.outputMint) return null;
  const keys = tx.transaction.message?.accountKeys;
  const payer = keys?.[0];
  const meta = tx.meta;
  const { preTokenBalances: pre, postTokenBalances: post } = meta;
  if (payer?.signer !== true || payer.pubkey !== req.wallet || !Array.isArray(pre) || !Array.isArray(post)) return null;
  const changes = new Map<string, { decimals: number; delta: bigint }>();
  const owned = new Set<number>();
  const previous = new Map<number, Balance>();
  for (const [balances, sign] of [[pre, -1], [post, 1]] as const) {
    const seen = new Set<number>();
    for (const row of balances) {
      const i = row?.accountIndex;
      if (!nonnegative(i) || !i || i >= keys.length || seen.has(i) || !row.mint) return null;
      seen.add(i);
      const prior = previous.get(i);
      if (prior && (prior.mint !== row.mint || prior.owner !== row.owner)) return null;
      previous.set(i, row);
      if (row.mint !== req.inputMint && row.mint !== req.outputMint) continue;
      if (!row.owner || !row.uiTokenAmount) return null;
      if (row.owner !== req.wallet) continue;
      owned.add(i);
      const { amount, decimals } = row.uiTokenAmount;
      const change = changes.get(row.mint) ?? { decimals, delta: BigInt(0) };
      if ((amount !== "0" && !positiveAtoms(amount)) || !nonnegative(decimals) ||
          decimals > 18 || decimals !== change.decimals) return null;
      change.delta += BigInt(amount) * BigInt(sign);
      changes.set(row.mint, change);
    }
  }
  if ([req.inputMint, req.outputMint].includes(SOL_MINT)) {
    if (!wire || changes.has(SOL_MINT)) return null;
    const native = nativeChange(meta, req, wire, owned);
    if (!native) return null;
    changes.set(SOL_MINT, native);
  }
  const input = changes.get(req.inputMint);
  const output = changes.get(req.outputMint);
  if (!input || !output || !positiveAtoms(String(-input.delta)) || !positiveAtoms(String(output.delta))) return null;
  return {
    spentRaw: String(-input.delta), receivedRaw: String(output.delta),
    inputDecimals: input.decimals, outputDecimals: output.decimals, feeLamports: meta.fee,
    unitsConsumed: nonnegative(meta.computeUnitsConsumed) ? meta.computeUnitsConsumed : null,
  };
}

export async function fetchSwapReceipt(url: string, req: ReceiptRequest, signal: AbortSignal) {
  const res = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getTransaction",
      params: [req.signature, { encoding: "base64", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
    }),
    signal, cache: "no-store", redirect: "error",
  });
  if (!res.ok) return null;
  const body = await res.json();
  const result = body?.result;
  if (body?.error || body?.id !== 1 || body.jsonrpc !== "2.0" ||
      result?.slot !== req.slot || result.meta?.err !== null ||
      result.transaction?.[1] !== "base64" || typeof result.transaction[0] !== "string") return null;
  const tx = decodeSwapTransaction(Buffer.from(result.transaction[0], "base64"));
  if (tx.signatures.length !== 1 || getBase58Decoder().decode(tx.signatures[0]) !== req.signature) return null;
  if (req.messageHash && await swapMessageHash(tx.message.serialize()) !== req.messageHash) {
    return { receipt: null, messageMismatch: true };
  }
  const accountKeys = tx.message.staticAccountKeys.map((k, i) => ({ pubkey: k.toBase58(), signer: i === 0 }));
  const receipt = readSwapReceipt({
    slot: result.slot, meta: result.meta,
    transaction: { signatures: [req.signature], message: { accountKeys } },
  }, req, tx.message);
  return { receipt };
}
