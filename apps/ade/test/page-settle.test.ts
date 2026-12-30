import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boundWaits, QUIET_FRAMES, scrollDrawn } from "../scripts/page-settle.mjs";

const FRAME_MS = 16;
const LASTS_MS = 700;
const LENGTH = 5000;
const [START, HALFWAY, END] = [4000, 3700, 3400];

/** A page whose frames the test draws, each at its time and with the place it shows. */
const log = { scrollHeight: LENGTH, scrollTop: START };
const page = { evaluate: (run: (given: unknown) => unknown, given: unknown) => run(given) };
let now = 0;
let next: (() => void) | null = null;

const draw = async (after: number, place: number) => {
  now += after;
  log.scrollTop = place;
  const run = next;
  next = null;
  run?.();
  await Promise.resolve();
};

/** Starts the wait and answers how it ended, or "waits". */
const waiting = () => {
  const state = { is: "waits" };
  void scrollDrawn(page as never, "log", LASTS_MS).then(
    () => (state.is = "drawn"),
    (error: Error) => (state.is = error.message),
  );
  return state;
};

beforeEach(() => {
  now = 0;
  next = null;
  log.scrollTop = START;
  vi.stubGlobal("document", { querySelector: () => log });
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (next = run));
});
afterEach(() => vi.unstubAllGlobals());

describe("scrollDrawn", () => {
  it("waits on while the last frame drawn shows the scroll halfway, however late it is", async () => {
    const wait = waiting();
    await draw(FRAME_MS, HALFWAY);
    now += 2 * LASTS_MS;
    await Promise.resolve();
    expect(wait.is).toBe("waits");

    await draw(FRAME_MS, HALFWAY);
    for (let frame = 0; frame < QUIET_FRAMES; frame += 1) {
      await draw(FRAME_MS, END);
      expect(wait.is).toBe("waits");
    }
    await draw(FRAME_MS, END);
    expect(wait.is).toBe("drawn");
  });

  it("does not take a scroll that has not begun for one that is over", async () => {
    const wait = waiting();
    for (let at = FRAME_MS; at < LASTS_MS; at += FRAME_MS) await draw(FRAME_MS, START);
    expect(wait.is).toBe("waits");
  });

  it("answers for a scroll that was ended halfway, so its check reads where it stopped", async () => {
    const wait = waiting();
    await draw(LASTS_MS, HALFWAY);
    for (let frame = 0; frame < QUIET_FRAMES; frame += 1) await draw(FRAME_MS, HALFWAY);
    expect(wait.is).toBe("drawn");
    expect(log.scrollTop).toBe(HALFWAY);
  });

  it("fails by name where the view never stands still", async () => {
    const wait = waiting();
    for (let frame = 0; wait.is === "waits" && frame < 100; frame += 1)
      await draw(LASTS_MS, START - frame);
    expect(wait.is).toMatch(/^log still scrolls after \d+ ms$/u);
  });
});

describe("boundWaits", () => {
  type Until = (met: () => boolean, what: string) => Promise<void>;
  const LIMIT_MS = 1000;
  const until: Until = (met, what) =>
    (globalThis as unknown as { __until: Until }).__until(met, what);

  beforeEach(() => {
    const opened = { addInitScript: (run: (given: unknown) => void, given: unknown) => run(given) };
    boundWaits(opened as never, LIMIT_MS);
  });
  afterEach(() => Reflect.deleteProperty(globalThis, "__until"));

  it("waits, however slow the frames, until what it waits for is there", async () => {
    let there = false;
    const wait = until(() => there, "the row");
    await draw(LIMIT_MS - FRAME_MS, START);
    there = true;
    await draw(LIMIT_MS, START);
    await expect(wait).resolves.toBeUndefined();
  });

  it("fails by name for what never comes", async () => {
    const wait = expect(until(() => false, "the row")).rejects.toThrow(
      "waited 1000 ms in vain for the row",
    );
    await draw(LIMIT_MS + FRAME_MS, START);
    await wait;
  });
});
