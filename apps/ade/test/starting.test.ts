// What starts work loads in a chunk of its own; a press waits for it once, or says it cannot load.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VIEW_UNAVAILABLE } from "../src/chunks";

const begin = () => undefined;

beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

/** The app's own model, whose part that starts work loads as `load` does. */
const fresh = async (load: () => Promise<{ startWork: unknown }>) => {
  vi.doMock("../src/features/start/model/start", load);
  const { whenStartLoads } = await import("../src/features/start/model/starting");
  const { useStartStore } = await import("../src/features/start/model/store");
  return { whenStartLoads, error: () => useStartStore.getState().error };
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

it("starts once however often the person presses while it loads", async () => {
  let loaded = (_module: { startWork: unknown }): void => undefined;
  const { whenStartLoads, error } = await fresh(() => new Promise((resolve) => (loaded = resolve)));
  const start = vi.fn();
  whenStartLoads(start);
  whenStartLoads(start);
  await settled();
  expect(start).not.toHaveBeenCalled();
  loaded({ startWork: begin });
  await settled();
  expect(start.mock.calls).toEqual([[begin]]);
  // Loaded, it starts in the press itself.
  whenStartLoads(start);
  expect(start).toHaveBeenCalledTimes(2);
  expect(error()).toBeNull();
});

it("starts nothing and says so with the code when it cannot load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { whenStartLoads, error } = await fresh(() => Promise.reject(new Error("gone")));
  const start = vi.fn();
  whenStartLoads(start);
  await settled();
  expect(start).not.toHaveBeenCalled();
  expect(error()).toEqual({ code: VIEW_UNAVAILABLE, stage: null });
});
