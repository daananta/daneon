import type { ExecutionFlowConfig } from "./execution-flow";

// Only the Terminal's single, freshly quoted Jupiter swap is eligible for a
// wallet signature. Simulation and wallet reads do not grant signing authority.
export function canSignMainnet(surface: "terminal" | "pipeline" | "portfolio", protocol: string) {
  return surface === "terminal" && protocol === "jupiter";
}

/** Price scenarios are visible on the graph, but have no live trigger watcher.
 * Include all dependent steps, including LP removal and conditional re-entry.
 */
export function scenarioStepIds(config: Pick<ExecutionFlowConfig, "steps" | "edges">) {
  // A collapsed loop or two-asset LP output cannot fund even a partial run.
  if (config.steps.some(s => (s.loopIterations ?? 1) > 1 ||
      (s.actionKind === "lp-withdraw" && ["orca", "raydium", "meteora"].includes(s.protocol))) ||
      config.edges?.some(e => e.kind === "loop-back")) return new Set(config.steps.map(s => s.id));
  const ids = new Set<string>();
  const children = new Map<string, string[]>();
  const add = (parent: string, child: string) => {
    const next = children.get(parent) ?? [];
    next.push(child);
    children.set(parent, next);
  };
  for (const step of config.steps) {
    if (/\b(?:shockPct|simPrice|priceChange|dropPct|spotShock|priceShock|targetPrice|tpPrice|slPrice)\b/i.test(step.conditionFormula ?? "")) {
      ids.add(step.id);
    }
    if (step.dependsOnStepId) add(step.dependsOnStepId, step.id);
    for (const id of step.dependsOnStepIds ?? []) add(id, step.id);
  }
  for (const edge of config.edges ?? []) {
    if (edge.kind === "conditional") ids.add(edge.to);
    if (edge.kind === "merge" || edge.kind === "handoff" || edge.kind === "split") add(edge.from, edge.to);
  }
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child);
  }
  return ids;
}
