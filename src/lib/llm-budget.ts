import { globalSingleton } from "./server-state";

const budget = globalSingleton("llmBudget", () => ({ day: -1, used: 0 }));

export function consumeLlmCall(): { allowed: boolean; used: number; limit: number } {
  const raw = process.env.LLM_DAILY_MAX_CALLS?.trim();
  const limit = raw && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : 2000;
  const day = Math.floor(Date.now() / 86_400_000);
  if (budget.day !== day) {
    budget.day = day;
    budget.used = 0;
  }
  const allowed = limit === 0 || budget.used < limit;
  if (allowed) budget.used += 1;
  return { allowed, used: budget.used, limit };
}

export function resetLlmBudgetForTest(): void {
  budget.day = -1;
  budget.used = 0;
}
