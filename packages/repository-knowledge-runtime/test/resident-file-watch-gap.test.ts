import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished, vi } from "vitest";

import { watchFiles } from "../src/resident-file-watch.js";

/** Longer than the later look after a gap. */
const EVERY_LOOK_MS = 5_000;

/** The listener of each open watch, for the test to call as the kernel would. */
const kernel = vi.hoisted(() => ({
  open: new Map<string, (event: string, name: string) => void>(),
}));

// The kernel says nothing by itself here, as macOS does around the opening of another watch.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  watch: (
    directory: string,
    _options: unknown,
    listener: (event: string, name: string) => void,
  ) => {
    kernel.open.set(directory, listener);
    return Object.assign(new EventEmitter(), {
      close(this: EventEmitter) {
        kernel.open.delete(directory);
        this.emit("close");
      },
    });
  },
}));

function scene() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const root = mkdtempSync(join(tmpdir(), "lervo-watch-gap-"));
  // Registered first, so it runs last: the looks that closing the watches asked for end here and
  // not in the next test.
  onTestFinished(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(EVERY_LOOK_MS);
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });
  const notify = vi.fn();
  const watching = (files: string[], trees: string[] = []) => {
    const watch = watchFiles(files, notify, undefined, trees);
    onTestFinished(() => watch.stop());
  };
  /** Another part of the process opens a watch of its own, which makes the gap. */
  const gap = () => {
    mkdirSync(join(root, "other"), { recursive: true });
    const other = watchFiles([join(root, "other", "x")], () => undefined);
    onTestFinished(() => other.stop());
    vi.advanceTimersByTime(EVERY_LOOK_MS);
  };
  return { root, notify, watching, gap };
}

it("finds a write that the opening of its own watch swallowed", () => {
  const { root, notify, watching } = scene();
  writeFileSync(join(root, "a"), "0");
  watching([join(root, "a")]);
  writeFileSync(join(root, "a"), "1 more");
  vi.advanceTimersByTime(EVERY_LOOK_MS);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("finds each kind of change that another watch swallowed, and says it once", () => {
  const { root, notify, watching, gap } = scene();
  mkdirSync(join(root, "tree/deep"), { recursive: true });
  writeFileSync(join(root, "a"), "0");
  watching([join(root, "a")], [join(root, "tree")]);
  gap();
  expect(notify).not.toHaveBeenCalled();

  const changes = [
    () => writeFileSync(join(root, "a"), "1"),
    () => rmSync(join(root, "a")),
    () => {
      writeFileSync(join(root, "a.new"), "2");
      renameSync(join(root, "a.new"), join(root, "a"));
    },
    () => writeFileSync(join(root, "tree/deep/role.json"), "{}"),
  ];
  for (const [index, change] of changes.entries()) {
    change();
    gap();
    expect(notify).toHaveBeenCalledTimes(index + 1);
  }
});

it("says nothing of a neighbouring file, nor again of a change the watch delivered", () => {
  const { root, notify, watching, gap } = scene();
  writeFileSync(join(root, "a"), "0");
  watching([join(root, "a")]);
  writeFileSync(join(root, "b"), "0");
  gap();
  expect(notify).not.toHaveBeenCalled();

  writeFileSync(join(root, "a"), "1");
  kernel.open.get(root)!("change", "a");
  expect(notify).toHaveBeenCalledTimes(1);
  gap();
  expect(notify).toHaveBeenCalledTimes(1);
});

it("follows a directory that appeared, or was replaced, inside a gap", () => {
  const { root, notify, watching, gap } = scene();
  watching([join(root, "later/on/a")]);
  mkdirSync(join(root, "later/on"), { recursive: true });
  writeFileSync(join(root, "later/on/a"), "0");
  gap();
  expect(notify).toHaveBeenCalled();
  expect(kernel.open.has(join(root, "later/on"))).toBe(true);

  notify.mockClear();
  renameSync(join(root, "later/on"), join(root, "later/off"));
  mkdirSync(join(root, "later/on"));
  gap();
  expect(notify).toHaveBeenCalled();

  notify.mockClear();
  writeFileSync(join(root, "later/on/a"), "1");
  gap();
  expect(notify).toHaveBeenCalledTimes(1);
});

it("looks at nothing once it stopped", () => {
  const { root, notify, gap } = scene();
  const watch = watchFiles([join(root, "a")], notify);
  watch.stop();
  writeFileSync(join(root, "a"), "1");
  gap();
  expect(notify).not.toHaveBeenCalled();
});
