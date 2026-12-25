import { afterEach, expect, it, vi } from "vitest";

import { withRetrievalPreparationBudget } from "../src/retrieval-preparation-budget.js";

afterEach(() => vi.useRealTimers());

it("aborts the work's signal when the deadline rejects the preparation", async () => {
  vi.useFakeTimers();
  let handed: AbortSignal | undefined;
  let steps = 0;
  const preparation = withRetrievalPreparationBudget(
    async (signal) => {
      handed = signal;
      // A reading loop that checks its signal between steps, as the repository scan does.
      for (;;) {
        signal.throwIfAborted();
        steps += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    { deadlineMs: 20 },
  );
  const rejected = expect(preparation).rejects.toMatchObject({ code: "context_budget_exceeded" });
  await vi.advanceTimersByTimeAsync(20);
  await rejected;
  expect(handed?.aborted).toBe(true);
  const stepsAtReject = steps;
  await vi.advanceTimersByTimeAsync(50);
  expect(steps).toBe(stepsAtReject);
});

it("aborts the work's signal when the caller gives up", async () => {
  const controller = new AbortController();
  let handed: AbortSignal | undefined;
  const preparation = withRetrievalPreparationBudget(
    (signal) => {
      handed = signal;
      return new Promise<never>(() => undefined);
    },
    { signal: controller.signal },
  );
  await Promise.resolve();
  controller.abort();
  await expect(preparation).rejects.toMatchObject({ code: "context_cancelled" });
  expect(handed?.aborted).toBe(true);
});
