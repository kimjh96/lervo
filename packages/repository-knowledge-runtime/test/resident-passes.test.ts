import { expect, it, vi } from "vitest";

import { residentPasses, type NextPass } from "../src/resident-passes.js";

const START = 1_000_000;
const DELAY = 45_000;
const FAR = 6 * 60 * 60_000;

/** `outcomes` are what each pass comes to, in order; a function runs inside its pass. */
function passes(outcomes: (NextPass | null | Error | (() => void))[]) {
  const clock = { now: START, held: false, stopped: false };
  const deadlines: number[] = [];
  const failures: string[] = [];
  const newWork = vi.fn(() => true);
  const pass = vi.fn(async () => {
    const next = outcomes.shift();
    if (next === undefined) throw new Error("no outcome left");
    if (next instanceof Error) throw next;
    if (typeof next !== "function") return next;
    next();
    return null;
  });
  const work = residentPasses({
    pass,
    held: async () => clock.held,
    setDeadline: (at) => void deadlines.push(at),
    onFailure: (error) => void failures.push(String(error)),
    stopped: () => clock.stopped,
    newWork,
    now: () => clock.now,
    startDelay: () => DELAY,
  });
  return { clock, deadlines, failures, newWork, pass, work };
}

it("brings a pass forward for new work, and not for what a pass has seen", async () => {
  const r = passes([]);
  r.work.arm();
  r.newWork.mockReturnValue(false);
  r.work.hurry();
  expect(r.deadlines).toEqual([START + DELAY]);
  r.newWork.mockReturnValue(true);
  r.work.hurry();
  // A burst of writes asks once.
  r.work.hurry();
  expect(r.deadlines).toEqual([START + DELAY, START + 1_000]);
});

it.each([
  ["a cycle's end", (work: ReturnType<typeof passes>["work"]) => work.arm(), DELAY],
  ["new work", (work: ReturnType<typeof passes>["work"]) => work.hurry(), 1_000],
])("brings a far moment a pass named forward at %s", async (_, ask, delay) => {
  const r = passes([{ inMilliseconds: FAR, orSooner: true }]);
  await r.work.run();
  ask(r.work);
  expect(r.deadlines).toEqual([START + FAR, START + delay]);
});

it("moves no moment that is sooner than what asks", async () => {
  const r = passes([{ inMilliseconds: 500, orSooner: true }]);
  await r.work.run();
  r.work.arm();
  r.work.hurry();
  // A deadline is never now: the timer refuses one that just fired.
  expect(r.deadlines).toEqual([START + 1_000]);
});

it.each([
  ["a pass that may not come sooner", { inMilliseconds: FAR, orSooner: false }, FAR],
  ["a failure's wait", new Error("disk"), 60_000],
])("cuts %s short for nothing", async (_, outcome, wait) => {
  const r = passes([outcome]);
  await r.work.run();
  r.work.arm();
  r.work.hurry();
  expect(r.deadlines).toEqual([START + wait]);
  // Nothing could come of the answer, so new work is not read for.
  expect(r.newWork).not.toHaveBeenCalled();
});

it("looks again after a pass for what was asked while it ran", async () => {
  const r = passes([() => r.work.hurry(), () => r.work.hurry()]);
  await r.work.run();
  await vi.waitFor(() => expect(r.deadlines).toEqual([START + 1_000]));
  // The work's own writes ask too, and arm nothing.
  r.newWork.mockReturnValue(false);
  await r.work.run();
  await vi.waitFor(() => expect(r.newWork).toHaveBeenCalledTimes(2));
  expect(r.deadlines).toHaveLength(1);
});

it("takes work it cannot read for new, and reports why", () => {
  const r = passes([]);
  r.newWork.mockImplementation(() => {
    throw new Error("locked");
  });
  r.work.hurry();
  expect(r.failures).toEqual(["Error: locked"]);
  expect(r.deadlines).toEqual([START + 1_000]);
});

it("runs nothing for a held repository, and arms nothing once the resident stopped", async () => {
  const r = passes([{ inMilliseconds: FAR, orSooner: true }]);
  r.clock.held = true;
  await r.work.run();
  expect(r.pass).not.toHaveBeenCalled();
  r.clock.held = false;
  r.clock.stopped = true;
  await r.work.run();
  r.work.arm();
  r.work.hurry();
  expect(r.deadlines).toEqual([]);
  expect(r.newWork).not.toHaveBeenCalled();
});
