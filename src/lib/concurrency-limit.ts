import { globalSingleton } from "./server-state";

type Route = "whiteboard-plan" | "compare" | "protocol-simulate";
const active = globalSingleton("concurrency", () => new Map<Route, number>());

export function acquireConcurrencySlot(key: Route, max: number): (() => void) | null {
  const count = active.get(key) ?? 0;
  if (!Number.isSafeInteger(max) || count >= max) return null;
  active.set(key, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (active.get(key) ?? 1) - 1;
    if (remaining > 0) active.set(key, remaining);
    else active.delete(key);
  };
}
