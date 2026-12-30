import { afterEach, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({ prefetch: vi.fn(), serve: vi.fn() }));
vi.mock("../src/resident-projection-prefetch.js", () => ({
  prefetchResidentProjections: ports.prefetch,
}));
vi.mock("../src/resident-projection-worker.js", () => ({
  serveResidentProjections: ports.serve,
}));

import { runResidentProjectionWorker } from "../src/resident-projection-command.js";

afterEach(() => vi.restoreAllMocks());

it("names in the resident's log each reading a repository could not keep", async () => {
  const movedAt = new Date("2026-12-30T00:00:00.000Z");
  ports.serve.mockImplementation(async (refresh: (root: string, movedAt: Date) => Promise<void>) =>
    refresh("/work/shop\nforged line", movedAt),
  );
  ports.prefetch.mockImplementation(async (_root, _movedAt, keepReadings) => {
    keepReadings([]);
    keepReadings([
      { cache: "file-reads", code: "preparation_cache_write_failed", reason: "ENOSPC" },
      { cache: "author-histories", code: "preparation_cache_history_moved" },
    ]);
  });
  // The worker ends its process once the resident is gone.
  vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const lines: string[] = [];
  await runResidentProjectionWorker({
    cwd: "/",
    stdout: () => undefined,
    stderr: (line) => lines.push(line),
  });

  expect(ports.prefetch).toHaveBeenCalledWith(
    "/work/shop\nforged line",
    movedAt,
    expect.any(Function),
  );
  expect(lines).toHaveLength(2);
  const stamp = String.raw`^\S+Z pid ${process.pid} lervo \S+ `;
  expect(lines[0]).toMatch(new RegExp(`${stamp}preparation_cache_write_failed: .*file-reads`, "u"));
  expect(lines[1]).toMatch(
    new RegExp(`${stamp}preparation_cache_history_moved: .*author-histories`, "u"),
  );
  for (const line of lines)
    expect(line).toMatch(
      /The next refresh prepares it again\. The repository is \/work\/shop forged line\.\n$/u,
    );
});
