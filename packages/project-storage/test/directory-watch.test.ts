import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished, vi } from "vitest";

import { onWatchGap, watchDirectory } from "../src/directory-watch.js";

/** Longer than the later look, so every look a gap asked for has run. */
const EVERY_LOOK_MS = 5_000;

function scene() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const root = mkdtempSync(join(tmpdir(), "lervo-directory-watch-"));
  // Registered first, so it runs last: the looks that closing the watches asked for end here and
  // not in the next test.
  onTestFinished(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(EVERY_LOOK_MS);
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "other"));
  const look = vi.fn();
  onTestFinished(onWatchGap(look));
  return { look, open: () => watchDirectory(join(root, "other"), {}, () => undefined) };
}

it("tells of the gap an opened watch makes, and of the one its closing makes", async () => {
  const { look, open } = scene();
  const watcher = open();
  expect(look).not.toHaveBeenCalled();
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(look).toHaveBeenCalledTimes(2);

  watcher.close();
  // Node tells of a close on the next tick.
  await new Promise((resolve) => setImmediate(resolve));
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(look).toHaveBeenCalledTimes(4);

  vi.advanceTimersByTime(EVERY_LOOK_MS * 100);
  expect(look).toHaveBeenCalledTimes(4);
});

it("tells of the gap a failed watch makes, which Node closes without saying so", () => {
  const { look, open } = scene();
  const watcher = open();
  watcher.on("error", () => undefined);
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  look.mockClear();
  watcher.emit("error", new Error("the watch failed"));
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(look).toHaveBeenCalledTimes(2);
  watcher.close();
});

it("keeps looking while watches open without a pause, and looks once more after the last", () => {
  const { look, open } = scene();
  const watchers = [];
  // One each 100 ms: never a pause as long as either look waits.
  for (let index = 0; index < 60; index += 1) {
    watchers.push(open());
    vi.advanceTimersByTime(100);
  }
  const during = look.mock.calls.length;
  expect(during).toBeGreaterThan(2);
  expect(during).toBeLessThan(60);
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(look.mock.calls.length).toBeGreaterThan(during);
  for (const watcher of watchers) watcher.close();
});

it("calls nobody who stopped, also when another look stops them", () => {
  const { look, open } = scene();
  const stopped = vi.fn();
  let stop = () => undefined as void;
  onTestFinished(onWatchGap(() => stop()));
  stop = onWatchGap(stopped);
  open().close();
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(look).toHaveBeenCalled();
  expect(stopped).not.toHaveBeenCalled();
});
