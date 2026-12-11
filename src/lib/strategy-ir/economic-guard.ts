import type { GenUiComputedVar, GenUiWidgetSpec } from "@/lib/genui-engine";
import { canonicalOnChainAsset, getLegPrimaryAsset, sameOnChainAsset } from "./assets";
import { clampNum, mapLendingProtocol, round2 } from "./formula-helpers";
import type { BorrowLeg, StrategyIR, SupplyLeg } from "./schema";
import type { EconomicInvariantFinding } from "./types";

export interface EconomicGuardResult {
  findings: EconomicInvariantFinding[];
  alerts: Extract<GenUiWidgetSpec, { type: "alert" }>[];
  extraComputed: GenUiComputedVar[];
  softWarnings: string[];
}

function supplyAprKeyFor(leg: SupplyLeg, totalSupplies: number): string {
  return totalSupplies === 1 ? "supplyAprPct" : `${leg.id}_aprPct`;
}

function borrowAprKeyFor(leg: BorrowLeg, totalBorrows: number): string {
  return totalBorrows === 1 ? "borrowAprPct" : `${leg.id}_borrowAprPct`;
}

/**
 * Truncates text to <= maxLen without ever slicing inside a `{{...}}` template token (0 Regex).
 */
function safeClipPreservingTemplates(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let cut = maxLen;
  const openIdx = text.lastIndexOf("{{", cut);
  if (openIdx >= 0) {
    const closeIdx = text.indexOf("}}", openIdx);
    if (closeIdx === -1 || closeIdx + 2 > cut) {
      cut = openIdx;
    }
  }
  return text.slice(0, Math.max(1, cut)).trimEnd();
}

/**
 * Pure TypeScript Protocol & Economic Invariant Pass (0 Regex).
 * Runs automatically over every validated `StrategyIR` across all lending protocols
 * (Kamino, marginfi, Drift) and all assets (USDC, USDT, SOL, etc.):
 * 1. Same-Protocol Same-Asset Conflict: detects `supply(P, A)` + `borrow(P, A)` as well as
 *    same-reserve `collateral(A) -> borrow(P, A)`, warning that lending protocols disallow
 *    supplying and borrowing the same reserve in one Obligation.
 * 2. Negative Carry Audit: detects `supply(A @ supplyApr)` + `borrow(A @ borrowApr > supplyApr)`
 *    (same or cross-protocol), quantifies exact negative carry `-(borrowApr - supplyApr)%/yr`,
 *    and suggests deploying idle supply capital directly instead of borrowing at a higher rate.
 */
export function runEconomicInvariantGuard(params: {
  ir: StrategyIR;
  isVi: boolean;
  legBudgetVarById: ReadonlyMap<string, string>;
}): EconomicGuardResult {
  const { ir, isVi, legBudgetVarById } = params;
  const supplyLegs = ir.legs.filter((l): l is SupplyLeg => l.kind === "supply");
  const borrowLegs = ir.legs.filter((l): l is BorrowLeg => l.kind === "borrow");

  const findings: EconomicInvariantFinding[] = [];
  const alerts: Extract<GenUiWidgetSpec, { type: "alert" }>[] = [];
  const extraComputed: GenUiComputedVar[] = [];
  const softWarnings: string[] = [];

  if (borrowLegs.length === 0) {
    return { findings, alerts, extraComputed, softWarnings };
  }

  const seenProtocolConflict = new Set<string>();
  const seenCarryPair = new Set<string>();
  let carryIdx = 0;

  const pushSameProtocolConflict = (
    protocol: BorrowLeg["protocol"],
    asset: string,
    supplyLegId: string,
    borrowLegId: string,
    activeGuard: string,
  ) => {
    const conflictKey = `${protocol}::${asset.toUpperCase()}`;
    if (seenProtocolConflict.has(conflictKey)) return;
    seenProtocolConflict.add(conflictKey);
    const proto = mapLendingProtocol(protocol);
    const title = isVi
      ? `Xung đột ${proto.label}: Vừa gửi vừa vay ${asset}`
      : `${proto.label} Conflict: Supply & Borrow ${asset}`;
    const message = isVi
      ? `${proto.label} không cho vừa gửi vừa vay ${asset} trong cùng 1 Obligation. Hãy tách Obligation/sub-account riêng hoặc chuyển nhánh gửi sang giao thức khác.`
      : `${proto.label} disallows supplying and borrowing ${asset} in the same Obligation. Use a separate Obligation/sub-account or move supply to another protocol.`;
    const warningCode = `same_protocol_same_asset:${protocol}:${asset}`;

    findings.push({
      kind: "same-protocol-same-asset",
      severity: "warning",
      protocol,
      borrowProtocol: protocol,
      asset,
      supplyLegId,
      borrowLegId,
      title,
      message,
      warningCode,
    });
    alerts.push({
      type: "alert",
      conditionFormula: activeGuard,
      severity: "warning",
      title: safeClipPreservingTemplates(title, 80),
      message: safeClipPreservingTemplates(message, 240),
    });
    softWarnings.push(
      `[${warningCode}] ${proto.label} disallows supply+borrow of ${asset} in one Obligation — split Obligation or switch supply protocol.`,
    );
  };

  for (const sup of supplyLegs) {
    const supAsset = canonicalOnChainAsset(sup.asset);
    const supAprDef = Number(clampNum(sup.aprPct ?? 6.5, 0, 50).toFixed(1));
    const supAprKey = supplyAprKeyFor(sup, supplyLegs.length);
    const supBudget = legBudgetVarById.get(sup.id) ?? "capitalUsd";
    const supProto = mapLendingProtocol(sup.protocol);

    for (const bor of borrowLegs) {
      const borAsset = canonicalOnChainAsset(bor.borrowAsset);
      if (!sameOnChainAsset(supAsset, borAsset)) continue;

      const borAprDef = Number(clampNum(bor.borrowAprPct ?? 8, 0, 40).toFixed(1));
      const borAprKey = borrowAprKeyFor(bor, borrowLegs.length);
      const borProto = mapLendingProtocol(bor.protocol);
      const activeGuard = `${supBudget} > 1 && ${bor.id}_debt0 > 1`;

      // Invariant 1: Same-Protocol Same-Asset Conflict
      if (sup.protocol === bor.protocol) {
        pushSameProtocolConflict(sup.protocol, supAsset, sup.id, bor.id, activeGuard);
      }

      // Invariant 2: Negative Carry (supply A at supplyApr while borrowing A at borrowApr > supplyApr)
      const carryPairKey = `${sup.id}::${bor.id}`;
      if (!seenCarryPair.has(carryPairKey)) {
        seenCarryPair.add(carryPairKey);
        const spreadPct = round2(supAprDef - borAprDef);
        const carryKey = `carry_${carryIdx}`;
        carryIdx += 1;

        extraComputed.push({
          key: carryKey,
          formula: `${supAprKey} - ${borAprKey}`,
        });

        const title = isVi
          ? `Lãi suất ròng âm (${supAsset}): {{${carryKey}}}%/năm`
          : `Negative Carry (${supAsset}): {{${carryKey}}}%/yr`;
        const message = isVi
          ? `Gửi ${supAsset} (${supProto.label} {{${supAprKey}}}%) vs vay ${supAsset} (${borProto.label} {{${borAprKey}}}%) → ròng {{${carryKey}}}%/năm. Nên dùng trực tiếp vốn ${supAsset} nhàn rỗi thay vì vay đắt.`
          : `Supply ${supAsset} (${supProto.label} {{${supAprKey}}}%) vs borrow ${supAsset} (${borProto.label} {{${borAprKey}}}%) → {{${carryKey}}}%/yr negative carry. Deploy idle ${supAsset} directly instead of borrowing.`;

        alerts.push({
          type: "alert",
          conditionFormula: `${carryKey} < -0.001 && ${activeGuard}`,
          severity: "warning",
          title: safeClipPreservingTemplates(title, 80),
          message: safeClipPreservingTemplates(message, 240),
          metricFormula: carryKey,
          metricFormat: "pct_signed",
        });

        if (borAprDef > supAprDef + 1e-6) {
          const warningCode = `negative_carry:${sup.protocol}:${bor.protocol}:${supAsset}`;
          findings.push({
            kind: "negative-carry",
            severity: "warning",
            protocol: sup.protocol,
            borrowProtocol: bor.protocol,
            asset: supAsset,
            supplyLegId: sup.id,
            borrowLegId: bor.id,
            supplyAprPct: supAprDef,
            borrowAprPct: borAprDef,
            carrySpreadPct: spreadPct,
            title: isVi
              ? `Lãi suất ròng âm (${supAsset}): ${spreadPct}%/năm`
              : `Negative Carry (${supAsset}): ${spreadPct}%/yr`,
            message: isVi
              ? `Gửi ${supAsset} (${supProto.label} ${supAprDef}%) vs vay ${supAsset} (${borProto.label} ${borAprDef}%) → ròng ${spreadPct}%/năm. Nên dùng trực tiếp vốn ${supAsset} nhàn rỗi thay vì vay đắt.`
              : `Supply ${supAsset} (${supProto.label} ${supAprDef}%) vs borrow ${supAsset} (${borProto.label} ${borAprDef}%) → ${spreadPct}%/yr negative carry. Deploy idle ${supAsset} directly instead of borrowing.`,
            warningCode,
          });
          softWarnings.push(
            `[${warningCode}] Negative carry ${spreadPct}%/yr (${supProto.label} supply ${supAprDef}% vs ${borProto.label} borrow ${borAprDef}% on ${supAsset}).`,
          );
        }
      }
    }
  }

  // Also detect same-reserve collateral -> borrow conflict (e.g. spot SOL -> borrow SOL on same protocol)
  for (const bor of borrowLegs) {
    const colLeg = ir.legs.find((l) => l.id === bor.collateralLegId);
    if (!colLeg || colLeg.kind === "supply") continue;
    const colAsset = canonicalOnChainAsset(getLegPrimaryAsset(colLeg));
    const borAsset = canonicalOnChainAsset(bor.borrowAsset);
    if (!sameOnChainAsset(colAsset, borAsset)) continue;
    const colBudget = legBudgetVarById.get(colLeg.id) ?? "capitalUsd";
    pushSameProtocolConflict(
      bor.protocol,
      borAsset,
      colLeg.id,
      bor.id,
      `${colBudget} > 1 && ${bor.id}_debt0 > 1`,
    );
  }

  return { findings, alerts, extraComputed, softWarnings };
}
