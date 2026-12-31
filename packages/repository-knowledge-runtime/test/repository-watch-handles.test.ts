import { EventEmitter } from "node:events";

import { beforeEach, expect, it, vi } from "vitest";

import { repositoryWatchHandles } from "../src/repository-watch-handles.js";

const kernel = vi.hoisted(() => ({ watchDirectory: vi.fn() }));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<object>()),
  watchDirectory: kernel.watchDirectory,
}));

class Watch extends EventEmitter {
  readonly close = vi.fn();
}

let opened: Map<string, Watch>;
beforeEach(() => {
  opened = new Map();
  kernel.watchDirectory.mockReset().mockImplementation((path: string) => {
    const watch = new Watch();
    opened.set(path, watch);
    return watch;
  });
});

function handles() {
  const lost = vi.fn();
  return { lost, watches: repositoryWatchHandles({ foldCase: false, lost }) };
}

it("closes a directory's watch and those below it, and leaves its neighbours open", () => {
  const { watches } = handles();
  for (const path of ["/r", "/r/a", "/r/a/b", "/r/ab"])
    expect(watches.open(path, path, false, vi.fn())).toBe(true);
  watches.closeDirectory("/r/a");
  expect(watches.paths()).toEqual(["/r", "/r/ab"]);
  expect([...opened].filter(([, watch]) => watch.close.mock.calls.length > 0)).toHaveLength(2);
  watches.closeDirectory("/r/unwatched");
  expect(watches.paths()).toEqual(["/r", "/r/ab"]);
  watches.closeAll();
  expect(watches.paths()).toEqual([]);
  expect([...opened.values()].map((watch) => watch.close.mock.calls.length)).toEqual([1, 1, 1, 1]);
});

it("begins no watch for a directory that is gone, and lets any other failure through", () => {
  const { watches } = handles();
  const refuse = (code: string) =>
    kernel.watchDirectory.mockImplementationOnce(() => {
      throw Object.assign(new Error(code), { code });
    });
  refuse("ENOENT");
  expect(watches.open("/gone", "/gone", false, vi.fn())).toBe(false);
  expect(watches.has("/gone")).toBe(false);
  refuse("EMFILE");
  expect(() => watches.open("/r", "/r", false, vi.fn())).toThrow("EMFILE");
});

it("tells of a watch that ends with an error", () => {
  const { watches, lost } = handles();
  watches.open("/r", "/real", true, vi.fn());
  const error = new Error("lost");
  opened.get("/real")?.emit("error", error);
  expect(lost).toHaveBeenCalledExactlyOnceWith(error);
});
