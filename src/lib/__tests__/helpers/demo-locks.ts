import { vi } from "vitest";

/** A FIFO test double. The lock is handed off on the next microtask, never inline. */
export function demoLocks() {
  let held = false;
  let tail = Promise.resolve();
  const request = vi.fn((_key: string, _options: { mode: string }, commit: () => boolean) => {
    const pending = tail.then(() => {
      held = true;
      try { return commit(); } finally { held = false; }
    });
    tail = pending.then(() => undefined, () => undefined);
    return pending;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  return { request, held: () => held };
}
