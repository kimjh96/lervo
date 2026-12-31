// When a look after a gap says that the repository changed (ADR-1166), without a watch or Git.
import { expect, it, vi } from "vitest";

import { lookAtRepositoryAfterGaps } from "../src/repository-gap-look.js";

const gaps = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock("@lervo/project-storage", () => ({
  onWatchGap: (look: () => void) => {
    gaps.listeners.add(look);
    return () => void gaps.listeners.delete(look);
  },
}));

const gap = () => {
  for (const look of [...gaps.listeners]) look();
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A repository whose readings the test answers one at a time. */
function scene() {
  const waiting: ((answer: string | Error) => void)[] = [];
  const changed = vi.fn();
  const read = vi.fn(
    () =>
      new Promise<string>((resolve, reject) =>
        waiting.push((answer) => (answer instanceof Error ? reject(answer) : resolve(answer))),
      ),
  );
  const looking = lookAtRepositoryAfterGaps({ read, changed });
  const answer = async (value: string | Error) => {
    waiting.shift()!(value);
    await settle();
  };
  return { read, changed, looking, answer };
}

it("says a change once, and nothing after a gap that hid none", async () => {
  const { read, changed, looking, answer } = scene();
  await answer("first");
  const stop = await looking;
  gap();
  await answer("first");
  expect(changed).not.toHaveBeenCalled();
  gap();
  await answer("second");
  expect(changed).toHaveBeenCalledTimes(1);
  gap();
  await answer("second");
  expect(changed).toHaveBeenCalledTimes(1);
  // No gap, no reading.
  expect(read).toHaveBeenCalledTimes(4);
  stop();
});

it("reads once more after the gaps that came while it read, the first reading included", async () => {
  const { read, changed, looking, answer } = scene();
  gap();
  gap();
  expect(read).toHaveBeenCalledTimes(1);
  await answer("before");
  const stop = await looking;
  expect(read).toHaveBeenCalledTimes(2);
  gap();
  await answer("after");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
  await answer("after");
  expect(read).toHaveBeenCalledTimes(3);
  stop();
});

it("takes a reading that failed for a change, and the next one too", async () => {
  const { changed, looking, answer } = scene();
  await answer("first");
  const stop = await looking;
  gap();
  await answer(new Error("Git ended"));
  expect(changed).toHaveBeenCalledTimes(1);
  // Whether anything moved while it could not be read is unknown.
  gap();
  await answer("first");
  expect(changed).toHaveBeenCalledTimes(2);
  stop();
});

it("says nothing once stopped, also of a reading on its way", async () => {
  const { read, changed, looking, answer } = scene();
  await answer("first");
  const stop = await looking;
  gap();
  gap();
  stop();
  expect(gaps.listeners.size).toBe(0);
  await answer("second");
  expect(changed).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(2);
});
