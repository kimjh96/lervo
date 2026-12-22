import type { ProjectStorage } from "@lervo/project-storage";
import { expect, it, vi } from "vitest";

import { convergenceReplayCache } from "../src/convergence-replay-cache.js";

/** A store with one convergence event; only a resumed read asks for the event it stopped at. */
function store() {
  const event = {
    seq: 1,
    eventId: "evt_baseline",
    type: "repository.knowledge.baseline.requested",
    payload: { obligationId: "obligation" },
  };
  const get = vi.fn(() => event);
  const list = ({ afterSeq = 0 }: { afterSeq?: number } = {}) => (afterSeq < 1 ? [event] : []);
  return { get, events: { get, list } as unknown as ProjectStorage["events"] };
}

it("resumes the repositories read last and starts over for the one it dropped", () => {
  const cache = convergenceReplayCache(2);
  const { get, events } = store();
  const resumed = (root: string) => {
    get.mockClear();
    cache.rows(root, events);
    return get.mock.calls.length > 0;
  };
  expect([resumed("a"), resumed("b"), resumed("a")]).toEqual([false, false, true]);
  // `b` is now the one read longest ago, so the third repository takes its place.
  expect(resumed("c")).toBe(false);
  expect([resumed("a"), resumed("c"), resumed("b")]).toEqual([true, true, false]);
});
