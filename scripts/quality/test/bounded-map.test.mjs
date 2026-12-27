import { expect, it } from "vitest";

import { mapBounded } from "../lib/bounded-map.mjs";

it("keeps input order with at most the limit in flight", async () => {
  let running = 0;
  let peak = 0;
  const results = await mapBounded([5, 1, 4, 2, 3], 2, async (value) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((done) => setTimeout(done, value));
    running -= 1;
    return value * 10;
  });
  expect(results).toEqual([50, 10, 40, 20, 30]);
  expect(peak).toBe(2);
});
