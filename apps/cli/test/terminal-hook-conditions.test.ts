import { expect, it } from "vitest";

import { terminalHookConditions } from "../src/terminal-hook-conditions.js";

/** A reader over lanes the test holds, on a host of `cores` whose one-minute load it sets. */
function reader(load: () => readonly number[] = () => [0], cores = 10) {
  const held = new Set<number>();
  const conditions = terminalHookConditions({
    held: () => [...held],
    readLoad: load,
    readCores: () => cores,
  });
  return {
    take(lane: number) {
      held.add(lane);
      conditions.taken(lane);
    },
    release: (lane: number) => held.delete(lane),
    at: (lane: number) => conditions.at(lane),
  };
}

it.each([
  [0, "0-1"],
  [10, "0-1"],
  [10.1, "1-2"],
  [20, "1-2"],
  [30, "2-3"],
  [40, "3-4"],
  [40.1, "4+"],
  [400, "4+"],
])("bands a one-minute load of %d on ten cores as %s", (load, band) => {
  expect(reader(() => [load, 1_000, 1_000]).at(1).load).toBe(band);
});

const unreadable = () => {
  throw new Error("no load");
};
it.each([
  ["cannot be read", unreadable, 10],
  ["is missing", () => [], 10],
  ["is no number", () => [Number.NaN], 10],
  ["has no core to share it", () => [0], 0],
])("calls the load unknown, never idle, when it %s", (_, load, cores) => {
  expect(reader(load, cores).at(1).load).toBe("unknown");
});

it("reads the load when the answer leaves, not when the hook was taken", () => {
  let load = 5;
  const hooks = reader(() => [load]);
  hooks.take(1);
  load = 35;
  expect(hooks.at(1).load).toBe("3-4");
});

it("keeps the most hooks each one had beside it, also when they ended before its answer", () => {
  const hooks = reader();
  hooks.take(1);
  expect(hooks.at(1).beside).toBe("0");
  hooks.take(2);
  hooks.take(3);
  hooks.release(2);
  hooks.release(3);
  expect(hooks.at(1).beside).toBe("2");
  // A later hook beside it is fewer than the most.
  hooks.take(2);
  expect(hooks.at(1).beside).toBe("2");
});

it("counts for a hook only what it held beside itself, not what its lane's last hook had", () => {
  const hooks = reader();
  hooks.take(1);
  hooks.take(2);
  hooks.release(1);
  hooks.release(2);
  hooks.take(2);
  expect(hooks.at(2).beside).toBe("0");
});

it("calls the hooks beside a lane unknown when it never saw the lane take one", () => {
  expect(reader().at(2).beside).toBe("unknown");
});
