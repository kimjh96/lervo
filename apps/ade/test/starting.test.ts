// What starts work loads in a chunk of its own; a press waits for it once, or says it cannot load.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VIEW_UNAVAILABLE } from "../src/chunks";
import type { Drafts } from "../src/ports";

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
  let loaded: ((module: { startWork: unknown }) => void) | undefined;
  const { whenStartLoads, error } = await fresh(() => new Promise((resolve) => (loaded = resolve)));
  const start = vi.fn();
  whenStartLoads(start);
  whenStartLoads(start);
  await vi.waitFor(() => expect(loaded).toBeDefined());
  expect(start).not.toHaveBeenCalled();
  loaded?.({ startWork: begin });
  await vi.waitFor(() => expect(start.mock.calls).toEqual([[begin]]));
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
  await vi.waitFor(() => expect(error()).toEqual({ code: VIEW_UNAVAILABLE, stage: null }));
  expect(start).not.toHaveBeenCalled();
});

describe("the words of a refused start", () => {
  const REFUSALS = "../src/features/start/model/refusals";
  let arrive: () => void;

  /** The refusals' words are on their way until `arrive`. */
  beforeEach(async () => {
    const real = await vi.importActual<object>(REFUSALS);
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    vi.doMock(REFUSALS, () => arrived.then(() => real));
  });
  afterEach(() => vi.doUnmock(REFUSALS));

  it("are there before a start can be refused", async () => {
    const { whenStartLoads } = await fresh(() => Promise.resolve({ startWork: begin }));
    const { refusalWords } = await import("../src/features/start/model/refusal-words");
    const start = vi.fn();
    whenStartLoads(start);
    await settled();
    expect(start).not.toHaveBeenCalled();
    arrive();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(refusalWords.state().kind).toBe("loaded");
  });

  it("are there before the line of a failed start can be pressed", async () => {
    const line = await import("../src/features/start/view/FailedStarts/LazyFailedStarts");
    const { refusalWords } = await import("../src/features/start/model/refusal-words");
    const { FailedStarts } = await import("../src/features/start/view/FailedStarts/FailedStarts");
    expect(FailedStarts).toBeTypeOf("function");
    let ready = false;
    const drafts = { read: () => "1" } as unknown as Drafts;
    const look = () => {
      renderToStaticMarkup(
        createElement(() => {
          ready = line.useFailedStartsReady(drafts);
          return null;
        }),
      );
      return ready;
    };
    line.preloadFailedStarts();
    await settled();
    expect(look()).toBe(false);
    arrive();
    await vi.waitFor(() => expect(look()).toBe(true));
    expect(refusalWords.state().kind).toBe("loaded");
  });
});
