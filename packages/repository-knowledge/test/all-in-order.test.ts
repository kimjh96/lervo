import { setTimeout as wait } from "node:timers/promises";

import { expect, it } from "vitest";

import { allInOrder } from "../src/all-in-order.js";

const fails = async (name: string, after: number): Promise<never> => {
  await wait(after);
  throw new Error(name);
};

it("throws the failure that stands first, whichever ended first", async () => {
  await expect(allInOrder([wait(1), fails("first", 30), fails("second", 0)])).rejects.toThrow(
    "first",
  );
  await expect(allInOrder([fails("first", 0), fails("second", 30)])).rejects.toThrow("first");
});

it("ends every look before it throws", async () => {
  let ended = false;
  const slow = wait(30).then(() => {
    ended = true;
  });
  await expect(allInOrder([fails("first", 0), slow])).rejects.toThrow("first");
  expect(ended).toBe(true);
});

it("gives the values in the order of the list", async () => {
  expect(await allInOrder([wait(20, "a"), 2, wait(0, null)])).toEqual(["a", 2, null]);
  expect(await allInOrder([])).toEqual([]);
});
