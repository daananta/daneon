import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import * as splStakePool from "@solana/spl-stake-pool";
import { PUBLIC_DRY_RUN_SIGNER } from "@/lib/jupiter-simulate";
import {
  buildProtocolDeepLink,
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { SOL_MINT } from "@/lib/solana-onchain";
import {
  assertOnlyAllowedSigners,
  buildSolscanProgramOrAccountUrl,
  JITO_STAKE_POOL_ADDRESS,
  resolveLiveSpotPriceUsd,
  resolvePublicDryRunTokenHolder,
  sanitizeProtocolTxError,
  simulateVersionedTxBase64,
  withFailoverConnection,
} from "./rpc";
import { buildJupiterProtocolTx } from "./jupiter";
import type { ProtocolTxRequest, ProtocolTxResponse } from "./types";

const JITO_PROGRAM_ID = PROTOCOL_PROGRAM_IDS.jito.programId;
const MIN_STAKE_LAMPORTS = 5_000_000; // 0.005 SOL

/**
 * Builds a REAL Solana Mainnet `VersionedTransaction` for Jito Liquid Staking:
 * - `stake` (SOL -> jitoSOL): invokes SPL Stake Pool `DepositSol` directly on
 *   `SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy` (`Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb`).
 * - `unstake` (jitoSOL -> SOL): invokes SPL Stake Pool `WithdrawSol` when pool
 *   reserve SOL covers the amount, otherwise builds a real Jupiter v6 swap
 *   (`jitoSOL -> SOL`) for instant zero-epoch-delay unstaking.
 * Always runs `simulateTransaction` on the built transaction and verifies real CPI.
 */
export async function buildJitoProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const isUnstake =
    req.actionKind === "unstake" ||
    (req.inputMint === JITOSOL_MINT && req.outputMint === SOL_MINT);
  const actionKind = isUnstake ? "unstake" : "stake";
  const deepLink = buildProtocolDeepLink("jito", {
    inputMint: isUnstake ? JITOSOL_MINT : SOL_MINT,
    outputMint: isUnstake ? SOL_MINT : JITOSOL_MINT,
  });

  const makeFailure = (error: string, code: string): ProtocolTxResponse => ({
    ok: false,
    protocol: "jito",
    protocolLabel: PROTOCOL_PROGRAM_IDS.jito.label,
    actionKind,
    transactions: [],
    simulation: {
      ok: false,
      rpcErr: error,
      errSummary: error,
      slot: null,
      unitsConsumed: null,
      programsInvoked: [],
      logs: [],
      targetProgramId: JITO_PROGRAM_ID,
      targetProgramInvoked: false,
      rpcEndpointLabel: "solana-rpc",
    },
    inAmountUi: null,
    outAmountUi: null,
    outAmountRaw: null,
    outSymbol: isUnstake ? "SOL" : "jitoSOL",
    priceImpactPct: null,
    routeLabels: [],
    poolAddress: JITO_STAKE_POOL_ADDRESS,
    tickLower: null,
    tickUpper: null,
    lpDepositSplit: null,
    verifiedProgramId: JITO_PROGRAM_ID,
    verifiedProgramName: PROTOCOL_PROGRAM_IDS.jito.label,
    summaryVi: `Không thể build giao dịch Jito Stake Pool: ${error}`,
    summaryEn: `Failed to build Jito Stake Pool transaction: ${error}`,
    warningVi: error,
    warningEn: error,
    solscanUrl: buildSolscanProgramOrAccountUrl("jito", JITO_STAKE_POOL_ADDRESS),
    deepLinkUrl: deepLink.url,
    deepLinkLabel: deepLink.label,
    latencyMs: Math.max(1, Date.now() - startedAt),
    error,
    code,
  });

  if (!isUnstake && req.inputMint && req.inputMint !== SOL_MINT) {
    return makeFailure(
      "Jito Stake Pool deposit requires native SOL input.",
      "INVALID_PAIR"
    );
  }
  if (!isUnstake && req.outputMint && req.outputMint !== JITOSOL_MINT) {
    return makeFailure(
      "Jito Stake Pool only mints jitoSOL. Use Jupiter swap for other liquid staking tokens (mSOL/bSOL).",
      "INVALID_PAIR"
    );
  }
  if (isUnstake && req.inputMint && req.inputMint !== JITOSOL_MINT) {
    return makeFailure(
      "Jito Stake Pool only unstakes jitoSOL. Use Jupiter swap for other liquid staking tokens (mSOL/bSOL).",
      "INVALID_PAIR"
    );
  }
  if (isUnstake && req.outputMint && req.outputMint !== SOL_MINT) {
    return makeFailure(
      "Jito Stake Pool unstake outputs native SOL.",
      "INVALID_PAIR"
    );
  }

  try {
    const userPubkey = new PublicKey(req.userPublicKey);
    const stakePoolPubkey = new PublicKey(JITO_STAKE_POOL_ADDRESS);

    // Resolve exact SOL / jitoSOL amount
    let inputAmountUi = req.inputAmountUi ?? 0;
    if (inputAmountUi <= 0 && req.amountRaw && /^\d+$/.test(req.amountRaw)) {
      inputAmountUi = Number(req.amountRaw) / 1e9;
    }
    if (inputAmountUi <= 0) {
      const spotUsd = await resolveLiveSpotPriceUsd(
        isUnstake ? JITOSOL_MINT : SOL_MINT
      );
      if (!Number.isFinite(spotUsd) || spotUsd <= 0) {
        return makeFailure(
          "Live USD price unavailable for token sizing — refusing unsafe fallback",
          "PRICE_UNAVAILABLE"
        );
      }
      const safeUsd = req.amountUsd ?? 100;
      inputAmountUi = safeUsd / spotUsd;
    }

    if (isUnstake) {
      // Try native SPL Stake Pool `withdrawSol` first (direct CPI into SPoo1Ku8...)
      // Constructed directly via StakePoolInstruction.withdrawSol with
      // sourceTransferAuthority = userPubkey so ZERO ephemeral delegate Keypair is created.
      try {
        let effectiveUnstakePubkey = userPubkey;
        let effectiveUnstakeUi = inputAmountUi;
        if (req.dryRunMode && req.userPublicKey === PUBLIC_DRY_RUN_SIGNER) {
          const holder = await resolvePublicDryRunTokenHolder(JITOSOL_MINT, 0.05);
          if (holder) {
            effectiveUnstakePubkey = new PublicKey(holder.owner);
            effectiveUnstakeUi = Math.min(
              inputAmountUi,
              Math.max(0.01, holder.balanceUi * 0.5)
            );
          }
        }

        const nativeRes = await withFailoverConnection(
          async ({ connection, rpcUrl }) => {
            const stakePoolAccount = await splStakePool.getStakePoolAccount(
              connection,
              stakePoolPubkey
            );
            const stakePool = stakePoolAccount.account.data;
            if (stakePool.solWithdrawAuthority) {
              throw new Error("JITO_SOL_WITHDRAW_AUTHORITY_REQUIRED");
            }

            const totalLamports = Number(stakePool.totalLamports.toString());
            const poolTokenSupply = Number(stakePool.poolTokenSupply.toString());
            const solPerJitoSol =
              poolTokenSupply > 0 ? totalLamports / poolTokenSupply : 1.15;
            const outSolUi = effectiveUnstakeUi * solPerJitoSol;
            const outLamportsRaw = Math.max(1, Math.round(outSolUi * 1e9));

            // Check reserve SOL balance before choosing direct withdrawSol vs instant Jupiter swap
            const reserveBalance = await connection.getBalance(
              stakePool.reserveStake,
              "processed"
            );
            const minReserveBuffer = 2_000_000_000; // keep 2 SOL buffer in reserve
            if (reserveBalance < outLamportsRaw + minReserveBuffer) {
              throw new Error("JITO_RESERVE_USE_JUPITER");
            }

            const [withdrawAuthority] = PublicKey.findProgramAddressSync(
              [stakePoolPubkey.toBuffer(), Buffer.from("withdraw")],
              splStakePool.STAKE_POOL_PROGRAM_ID
            );
            const sourcePoolAccount = getAssociatedTokenAddressSync(
              stakePool.poolMint,
              effectiveUnstakePubkey
            );
            const poolTokens = Math.max(
              1,
              Math.round(effectiveUnstakeUi * 1e9)
            );

            const instructions: TransactionInstruction[] = [
              splStakePool.StakePoolInstruction.withdrawSol({
                stakePool: stakePoolPubkey,
                withdrawAuthority,
                sourceTransferAuthority: effectiveUnstakePubkey,
                sourcePoolAccount,
                reserveStake: stakePool.reserveStake,
                destinationSystemAccount: effectiveUnstakePubkey,
                managerFeeAccount: stakePool.managerFeeAccount,
                poolMint: stakePool.poolMint,
                poolTokens,
              }),
            ];

            const { blockhash, lastValidBlockHeight } =
              await connection.getLatestBlockhash("processed");
            const msg = new TransactionMessage({
              payerKey: effectiveUnstakePubkey,
              recentBlockhash: blockhash,
              instructions,
            }).compileToV0Message();
            const tx = new VersionedTransaction(msg);
            assertOnlyAllowedSigners(
              tx,
              [effectiveUnstakePubkey],
              "jito:withdrawSol"
            );
            const txBase64 = Buffer.from(tx.serialize()).toString("base64");

            const simulation = await simulateVersionedTxBase64({
              txBase64,
              targetProgramId: JITO_PROGRAM_ID,
              dryRunMode: req.dryRunMode,
              preferredRpcUrl: rpcUrl,
            });

            return {
              txBase64,
              lastValidBlockHeight,
              simulation,
              outSolUi: inputAmountUi * solPerJitoSol,
              outLamportsRaw: Math.max(
                1,
                Math.round(inputAmountUi * solPerJitoSol * 1e9)
              ),
            };
          }
        );

        if (nativeRes.simulation.ok) {
          return {
            ok: true,
            protocol: "jito",
            protocolLabel: PROTOCOL_PROGRAM_IDS.jito.label,
            actionKind: "unstake",
            transactions: [
              {
                transactionBase64: nativeRes.txBase64,
                labelVi: `Unstake ${inputAmountUi.toFixed(4)} jitoSOL → ~${nativeRes.outSolUi.toFixed(4)} SOL (Jito Stake Pool)`,
                labelEn: `Unstake ${inputAmountUi.toFixed(4)} jitoSOL → ~${nativeRes.outSolUi.toFixed(4)} SOL (Jito Stake Pool)`,
                lastValidBlockHeight: nativeRes.lastValidBlockHeight,
                requiredClientSigners: [],
                positionMint: null,
              },
            ],
            simulation: nativeRes.simulation,
            inAmountUi: Number(inputAmountUi.toFixed(6)),
            outAmountUi: Number(nativeRes.outSolUi.toFixed(6)),
            outAmountRaw: String(nativeRes.outLamportsRaw),
            outSymbol: "SOL",
            priceImpactPct: 0,
            routeLabels: ["Jito Stake Pool (WithdrawSol)"],
            poolAddress: JITO_STAKE_POOL_ADDRESS,
            tickLower: null,
            tickUpper: null,
            lpDepositSplit: null,
            verifiedProgramId: JITO_PROGRAM_ID,
            verifiedProgramName: PROTOCOL_PROGRAM_IDS.jito.label,
            summaryVi: `✓ Đã build & mô phỏng CPI thật Jito Stake Pool WithdrawSol: ${inputAmountUi.toFixed(4)} jitoSOL → ~${nativeRes.outSolUi.toFixed(4)} SOL.`,
            summaryEn: `✓ Built & simulated real Jito Stake Pool WithdrawSol CPI: ${inputAmountUi.toFixed(4)} jitoSOL → ~${nativeRes.outSolUi.toFixed(4)} SOL.`,
            warningVi: null,
            warningEn: null,
            solscanUrl: buildSolscanProgramOrAccountUrl(
              "jito",
              JITO_STAKE_POOL_ADDRESS
            ),
            deepLinkUrl: deepLink.url,
            deepLinkLabel: deepLink.label,
            latencyMs: Math.max(1, Date.now() - startedAt),
          };
        }
      } catch {
        // Fall through to instant Jupiter swap jitoSOL -> SOL (real JUP6 CPI)
      }

      // Instant liquid unstake via Jupiter v6 (real JUP6Lkb... CPI!)
      const jupUnstake = await buildJupiterProtocolTx({
        ...req,
        protocol: "jupiter",
        actionKind: "swap",
        inputMint: JITOSOL_MINT,
        outputMint: SOL_MINT,
        outputSymbol: "SOL",
        inputAmountUi,
        amountRaw: String(Math.max(1_000_000, Math.round(inputAmountUi * 1e9))),
      });
      return {
        ...jupUnstake,
        protocol: "jito",
        protocolLabel: `${PROTOCOL_PROGRAM_IDS.jito.label} (Instant Unstake)`,
        actionKind: "unstake",
        summaryVi: jupUnstake.ok
          ? `✓ Đã build & mô phỏng CPI thật Unstake tức thì jitoSOL → SOL qua Jupiter (${inputAmountUi.toFixed(4)} jitoSOL → ~${(jupUnstake.outAmountUi ?? 0).toFixed(4)} SOL).`
          : jupUnstake.summaryVi,
        summaryEn: jupUnstake.ok
          ? `✓ Built & simulated real instant jitoSOL → SOL unstake CPI via Jupiter (${inputAmountUi.toFixed(4)} jitoSOL → ~${(jupUnstake.outAmountUi ?? 0).toFixed(4)} SOL).`
          : jupUnstake.summaryEn,
      };
    }

    // Native Jito Stake Pool `DepositSol` (SOL -> jitoSOL) invoking SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy
    const lamports = Math.max(
      MIN_STAKE_LAMPORTS,
      Math.round(inputAmountUi * 1e9)
    );
    const effectiveSolUi = lamports / 1e9;

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      const stakePoolAccount = await splStakePool.getStakePoolAccount(
        connection,
        stakePoolPubkey
      );
      const stakePool = stakePoolAccount.account.data;
      const totalLamports = Number(stakePool.totalLamports.toString());
      const poolTokenSupply = Number(stakePool.poolTokenSupply.toString());
      const jitoSolPerSol =
        totalLamports > 0 ? poolTokenSupply / totalLamports : 0.87;
      const estimatedJitoSolUi = effectiveSolUi * jitoSolPerSol;
      const estimatedJitoSolRaw = Math.max(
        1,
        Math.round(estimatedJitoSolUi * 1e9)
      );

      // Construct StakePoolInstruction.depositSol directly with fundingAccount = userPubkey
      // so ZERO ephemeral transfer Keypair is ever generated or discarded.
      const [withdrawAuthority] = PublicKey.findProgramAddressSync(
        [stakePoolPubkey.toBuffer(), Buffer.from("withdraw")],
        splStakePool.STAKE_POOL_PROGRAM_ID
      );
      const destinationPoolAccount = getAssociatedTokenAddressSync(
        stakePool.poolMint,
        userPubkey
      );
      const existingAta = await connection.getAccountInfo(
        destinationPoolAccount,
        "processed"
      );
      const instructions: TransactionInstruction[] = [];
      if (!existingAta) {
        instructions.push(
          createAssociatedTokenAccountIdempotentInstruction(
            userPubkey,
            destinationPoolAccount,
            userPubkey,
            stakePool.poolMint
          )
        );
      }
      instructions.push(
        splStakePool.StakePoolInstruction.depositSol({
          stakePool: stakePoolPubkey,
          withdrawAuthority,
          reserveStake: stakePool.reserveStake,
          fundingAccount: userPubkey,
          destinationPoolAccount,
          managerFeeAccount: stakePool.managerFeeAccount,
          referralPoolAccount: destinationPoolAccount,
          poolMint: stakePool.poolMint,
          lamports,
        })
      );

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("processed");
      const msg = new TransactionMessage({
        payerKey: userPubkey,
        recentBlockhash: blockhash,
        instructions,
      }).compileToV0Message();
      const tx = new VersionedTransaction(msg);
      assertOnlyAllowedSigners(tx, [userPubkey], "jito:depositSol");
      const txBase64 = Buffer.from(tx.serialize()).toString("base64");

      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: JITO_PROGRAM_ID,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      return {
        txBase64,
        lastValidBlockHeight,
        simulation,
        estimatedJitoSolUi,
        estimatedJitoSolRaw,
      };
    });

    const ok = built.simulation.ok;
    return {
      ok,
      protocol: "jito",
      protocolLabel: PROTOCOL_PROGRAM_IDS.jito.label,
      actionKind,
      transactions: ok
        ? [
            {
              transactionBase64: built.txBase64,
              labelVi: `Stake ${effectiveSolUi.toFixed(4)} SOL → ~${built.estimatedJitoSolUi.toFixed(4)} jitoSOL (Jito Stake Pool)`,
              labelEn: `Stake ${effectiveSolUi.toFixed(4)} SOL → ~${built.estimatedJitoSolUi.toFixed(4)} jitoSOL (Jito Stake Pool)`,
              lastValidBlockHeight: built.lastValidBlockHeight,
              requiredClientSigners: [],
              positionMint: null,
            },
          ]
        : [],
      simulation: built.simulation,
      inAmountUi: Number(effectiveSolUi.toFixed(6)),
      outAmountUi: Number(built.estimatedJitoSolUi.toFixed(6)),
      outAmountRaw: String(built.estimatedJitoSolRaw),
      outSymbol: "jitoSOL",
      priceImpactPct: 0,
      routeLabels: ["Jito Stake Pool (DepositSol)"],
      poolAddress: JITO_STAKE_POOL_ADDRESS,
      tickLower: null,
      tickUpper: null,
      lpDepositSplit: null,
      verifiedProgramId: JITO_PROGRAM_ID,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.jito.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Jito Stake Pool DepositSol (${effectiveSolUi.toFixed(4)} SOL → ~${built.estimatedJitoSolUi.toFixed(4)} jitoSOL).`
        : `Mô phỏng Jito Stake Pool DepositSol thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Jito Stake Pool DepositSol CPI (${effectiveSolUi.toFixed(4)} SOL → ~${built.estimatedJitoSolUi.toFixed(4)} jitoSOL).`
        : `Jito Stake Pool DepositSol simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok
        ? null
        : built.simulation.errSummary ??
          "Không thể mô phỏng lệnh DepositSol vào Jito Stake Pool.",
      warningEn: ok
        ? null
        : built.simulation.errSummary ??
          "Could not simulate Jito Stake Pool DepositSol instruction.",
      solscanUrl: buildSolscanProgramOrAccountUrl(
        "jito",
        JITO_STAKE_POOL_ADDRESS
      ),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error:
              built.simulation.errSummary ??
              "Jito DepositSol simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    const errMsg = sanitizeProtocolTxError(
      err,
      "Failed to build Jito Stake Pool transaction"
    );
    return makeFailure(errMsg, "JITO_TX_BUILD_FAILED");
  }
}
