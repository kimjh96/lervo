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
  /** Why no directory can be listed, or null. */
  unlisted: null as string | null,
  /** How many paths were read. */
  reads: 0,
}));

// The kernel says nothing by itself here, as macOS does around the opening of another watch.
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    readdirSync: (...input: Parameters<typeof real.readdirSync>) => {
      if (kernel.unlisted !== null)
        throw Object.assign(new Error("not listed"), { code: kernel.unlisted });
      return real.readdirSync(...input);
    },
    statSync: (...input: Parameters<typeof real.statSync>) => {
      kernel.reads += 1;
      return real.statSync(...input);
    },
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
  };
});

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

it("reads only the named path for a change in a tree, and keeps it known after the gap", () => {
  const { root, notify, watching, gap } = scene();
  mkdirSync(join(root, "tree"));
  for (let index = 0; index < 50; index += 1) writeFileSync(join(root, `tree/${index}`), "0");
  watching([], [join(root, "tree")]);
  gap();

  // Written, made, and removed: each told by the watch, so the gap after them has nothing to add.
  writeFileSync(join(root, "tree/7"), "1");
  writeFileSync(join(root, "tree/new"), "0");
  rmSync(join(root, "tree/8"));
  kernel.reads = 0;
  for (const name of ["7", "new", "8"]) kernel.open.get(join(root, "tree"))!("change", name);
  // The path itself, and the tree's own identity.
  expect(kernel.reads).toBe(6);
  expect(notify).toHaveBeenCalledTimes(3);
  gap();
  expect(notify).toHaveBeenCalledTimes(3);
});

it("tells why a tree cannot be listed, and does not take it for an empty one", () => {
  const { root, notify, gap } = scene();
  mkdirSync(join(root, "tree"));
  writeFileSync(join(root, "tree/role.json"), "{}");
  const failures: unknown[] = [];
  const failed = (error: unknown) => void failures.push((error as NodeJS.ErrnoException).code);
  const watch = watchFiles([], notify, failed, [join(root, "tree")]);
  onTestFinished(() => watch.stop());
  onTestFinished(() => void (kernel.unlisted = null));
  kernel.unlisted = "EACCES";
  gap();
  expect(new Set(failures)).toEqual(new Set(["EACCES"]));
  expect(notify).toHaveBeenCalledTimes(1);

  // Readable again: what is there now is read by whoever is told.
  kernel.unlisted = null;
  gap();
  expect(notify).toHaveBeenCalledTimes(2);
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
