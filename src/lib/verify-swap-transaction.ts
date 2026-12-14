import { ComputeBudgetProgram, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { SOL_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./solana-assets";
import { PROTOCOL_PROGRAM_IDS } from "./protocol-simulate";
import { PRIORITY_FEE_TIERS, type PriorityFeeTier } from "./swap-utils";
import { positiveAtoms, type SwapIntent } from "./swap-intent";

const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const JUPITER = PROTOCOL_PROGRAM_IDS.jupiter.programId;
const EVENT_AUTHORITY = PublicKey.findProgramAddressSync(
  [new TextEncoder().encode("__event_authority")], new PublicKey(JUPITER)
)[0].toBase58();
const SYSTEM = SystemProgram.programId.toBase58();
const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
// Anchor discriminators for route and shared_accounts_route.
// Account order and trailing fields: github.com/jup-ag/jupiter-cpi/blob/main/idl.json
const ROUTE = "e517cb977ae3ad2a";
const SHARED = "c1209b3341d69c81";

type Order = SwapIntent & {
  wallet: string;
  quotedOut: string;
  minimumOut: string;
  priorityFeeTier: PriorityFeeTier;
};

function tokenAccounts(owner: PublicKey, mint: string) {
  return TOKEN_PROGRAMS.map(program =>
    PublicKey.findProgramAddressSync(
      [owner.toBytes(), new PublicKey(program).toBytes(), new PublicKey(mint).toBytes()], ATA
    )[0].toBase58()
  );
}

export function wrappedSolAccount(wallet: string) {
  return tokenAccounts(new PublicKey(wallet), SOL_MINT)[0];
}

// Reject unused trailing bytes and non-canonical wire encodings. The wallet
// must receive exactly what the server sent to simulateTransaction.
export function decodeSwapTransaction(bytes: Uint8Array): VersionedTransaction {
  if (!bytes.length || bytes.length > 1232) throw new Error("Invalid swap transaction length");
  const tx = VersionedTransaction.deserialize(bytes);
  const canonical = tx.serialize();
  if (bytes.length !== canonical.length || !canonical.every((b, i) => bytes[i] === b)) {
    throw new Error("Non-canonical swap transaction");
  }
  return tx;
}

/** Narrow signable subset. Unknown instructions, extra transfers, unresolved
 * wallet accounts, and unsupported Jupiter versions stay simulation-only.
 * This checks the outer instructions. It does not attest to downstream AMMs.
 */
export function verifySwapTransaction(tx: VersionedTransaction, order: Order): boolean {
  const { message } = tx;
  const keys = message.staticAccountKeys;
  const wallet = keys[0];
  if (tx.signatures.length !== 1 || tx.signatures[0].length !== 64 || tx.signatures[0].some(b => b !== 0) ||
      message.header.numRequiredSignatures !== 1 || wallet?.toBase58() !== order.wallet ||
      message.header.numReadonlySignedAccounts !== 0 || message.addressTableLookups.length > 0 ||
      !Number.isInteger(order.slippageBps) || order.slippageBps < 1 || order.slippageBps > 5000 ||
      !positiveAtoms(order.quotedOut) || !positiveAtoms(order.minimumOut) ||
      !positiveAtoms(order.amountRaw) || order.inputMint === order.outputMint) return false;
  const source = tokenAccounts(wallet, order.inputMint);
  const destination = tokenAccounts(wallet, order.outputMint);
  const nativeIn = order.inputMint === SOL_MINT;
  const nativeAccount = nativeIn ? source[0] : order.outputMint === SOL_MINT ? destination[0] : null;
  let routes = 0;
  let wrapped = false;
  let closed = false;
  let synced = false;
  let computeLimit: number | undefined;
  let microLamports: bigint | undefined;
  for (const ix of message.compiledInstructions) {
    if (ix.accountKeyIndexes.some(i => i >= keys.length)) return false;
    const program = keys[ix.programIdIndex]?.toBase58();
    const account = (i: number) => keys[ix.accountKeyIndexes[i]]?.toBase58() ?? "";
    const bytes = ix.data;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (program === ComputeBudgetProgram.programId.toBase58()) {
      if (ix.accountKeyIndexes.length || routes) return false;
      if (bytes[0] === 2 && bytes.length === 5 && computeLimit === undefined) computeLimit = data.getUint32(1, true);
      else if (bytes[0] === 3 && bytes.length === 9 && microLamports === undefined) microLamports = data.getBigUint64(1, true);
      else return false;
    } else if (program === ATA.toBase58()) {
      const programIndex = TOKEN_PROGRAMS.indexOf(account(5));
      const accounts = account(3) === order.inputMint ? source : account(3) === order.outputMint ? destination : null;
      if (routes > 0 || !accounts || ix.accountKeyIndexes.length !== 6 || account(4) !== SYSTEM ||
          programIndex < 0 || accounts[programIndex] !== account(1) ||
          (account(3) === SOL_MINT && programIndex !== 0) ||
          bytes.length > 1 || (bytes.length === 1 && bytes[0] !== 0 && bytes[0] !== 1) ||
          account(0) !== order.wallet || account(2) !== order.wallet) return false;
    } else if (program === SYSTEM) {
      if (ix.accountKeyIndexes.length !== 2 || !nativeIn || wrapped || routes > 0 || bytes.length !== 12 || data.getUint32(0, true) !== 2 ||
          account(0) !== order.wallet || account(1) !== nativeAccount ||
          data.getBigUint64(4, true).toString() !== order.amountRaw) return false;
      wrapped = true;
    } else if (program === TOKEN_PROGRAM_ID) {
      if (!nativeAccount || bytes.length !== 1 || account(0) !== nativeAccount) return false;
      if (bytes[0] === 17 && ix.accountKeyIndexes.length === 1 && wrapped && !synced && !routes) {
        synced = true;
        continue;
      }
      if (bytes[0] !== 9 || ix.accountKeyIndexes.length !== 3 || !routes || closed ||
          account(1) !== order.wallet || account(2) !== order.wallet) return false;
      closed = true;
    } else if (program === JUPITER) {
      if (++routes > 1 || bytes.length < 32) return false;
      const kind = Array.from(bytes.subarray(0, 8), b => b.toString(16).padStart(2, "0")).join("");
      const shared = kind === SHARED;
      if (!shared && kind !== ROUTE) return false;
      const stepsOffset = shared ? 9 : 8;
      const steps = data.getUint32(stepsOffset, true);
      const src = source.indexOf(account(shared ? 3 : 2));
      const dst = destination.indexOf(account(shared ? 6 : 3));
      // Every RoutePlanStep has at least the enum tag, percent and two indices.
      if (!steps || stepsOffset + 4 + steps * 4 + 19 > bytes.length ||
          src < 0 || dst < 0 || (nativeIn && (src !== 0 || !synced)) ||
          (order.outputMint === SOL_MINT && dst !== 0) ||
          account(0) !== TOKEN_PROGRAM_ID || account(shared ? 2 : 1) !== order.wallet ||
          account(shared ? 8 : 5) !== order.outputMint ||
          account(shared ? 9 : 6) !== JUPITER || account(shared ? 11 : 7) !== EVENT_AUTHORITY ||
          account(shared ? 12 : 8) !== JUPITER ||
          (shared && (account(7) !== order.inputMint || ![TOKEN_2022_PROGRAM_ID, JUPITER].includes(account(10))))) return false;
      if (!shared && account(4) !== JUPITER && !destination.includes(account(4))) return false;
      const tail = bytes.length - 19;
      const amount = data.getBigUint64(tail, true);
      const out = data.getBigUint64(tail + 8, true);
      const bps = data.getUint16(tail + 16, true);
      if (amount.toString() !== order.amountRaw || out.toString() !== order.quotedOut ||
          bps > order.slippageBps || bytes[tail + 18] !== 0 ||
          out * BigInt(10000 - bps) / BigInt(10000) < BigInt(order.minimumOut)) return false;
    } else {
      return false;
    }
  }
  const cap = PRIORITY_FEE_TIERS.find(t => t.id === order.priorityFeeTier)?.maxLamports;
  const limit = computeLimit ?? 1_400_000;
  return routes === 1 && (!nativeIn || wrapped) && (!nativeAccount || closed) &&
    cap !== undefined && limit > 0 && limit <= 1_400_000 &&
    (microLamports ?? BigInt(0)) * BigInt(limit) <= BigInt(cap) * BigInt(1_000_000);
}
