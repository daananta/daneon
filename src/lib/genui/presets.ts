export {
  attachHistoricalBacktestIfAvailable,
  buildCalibratedLeverageFallbackSpec,
  buildDynamicFollowUpPrompts,
  buildEvidenceMarketContext,
  detectCustomCalcFromPrompt,
  extractDefaultGenUiValues,
  mergeCompatibleGenUiValues,
  resolveNodeCustomCalc,
  type AttachHistoricalBacktestOptions,
} from "./presets/shared";

export {
  buildClmmLpVsHodlSpec,
  type BuildClmmLpVsHodlOptions,
} from "./presets/clmm-lp";

export {
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
  formatConciseVerdictTitle,
  type BuildQuickVerdictGenUiOptions,
} from "./presets/quick-verdict";

export {
  buildMultiPoolLossBudgetSpec,
  type BuildMultiPoolLossBudgetOptions,
} from "./presets/loss-budget";

export {
  buildWalletPortfolioStressSpec,
  buildWalletSurgerySpec,
  type BuildWalletSurgeryOptions,
} from "./presets/wallet-surgery";

export {
  buildMultiBranchAllocationFallbackSpec,
  buildUnleveragedMultiBranchFallbackSpec,
  type BuildUnleveragedMultiBranchOptions,
} from "./presets/multi-branch";

export {
  buildCrossAssetSpotVsLpSpec,
  type BuildCrossAssetSpotVsLpOptions,
} from "./presets/cross-asset";

export {
  detectBespokeGenUiFallback,
  resolveNodeGenUiApp,
  validatePlanGenUiApps,
} from "./presets/dispatcher";
