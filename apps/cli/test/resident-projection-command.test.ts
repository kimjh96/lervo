import { afterEach, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({ prefetch: vi.fn(), serve: vi.fn() }));
vi.mock("../src/resident-projection-prefetch.js", () => ({
  prefetchResidentProjections: ports.prefetch,
}));
vi.mock("../src/resident-projection-worker.js", () => ({
  serveResidentProjections: ports.serve,
}));

import type { prefetchResidentProjections } from "../src/resident-projection-prefetch.js";
import { runResidentProjectionWorker } from "../src/resident-projection-command.js";

afterEach(() => vi.restoreAllMocks());

it("names in the resident's log each reading a repository could not keep, and what became of its generated knowledge", async () => {
  const movedAt = new Date("2026-12-30T00:00:00.000Z");
  ports.serve.mockImplementation(async (refresh: (root: string, movedAt: Date) => Promise<void>) =>
    refresh("/work/shop\nforged line", movedAt),
  );
  const refresh: typeof prefetchResidentProjections = async (
    root,
    _movedAt,
    keepReadings,
    tellBundleRefresh,
    tellUnkeptFailure,
  ) => {
    keepReadings([]);
    keepReadings([
      { cache: "file-reads", code: "preparation_cache_write_failed", reason: "ENOSPC" },
      { cache: "author-histories", code: "preparation_cache_history_moved" },
    ]);
    tellBundleRefresh(root, { status: "rebuilt", files: 3 });
    tellBundleRefresh(root, { status: "held", code: "knowledge_plan_blocked" });
    tellBundleRefresh(root, { status: "failed", code: "knowledge_plan_stale", detail: "moved on" });
    tellBundleRefresh(root, { status: "failed", code: "unclassified_failure", detail: null });
    tellBundleRefresh(root, { status: "left", folders: ["state/apply-1-a", "state/apply-2-b"] });
    tellBundleRefresh(root, { status: "left_unread", code: "EACCES", detail: "not allowed" });
    tellUnkeptFailure(root, "no space\nleft");
  };
  ports.prefetch.mockImplementation(refresh);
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
    expect.any(Function),
    expect.any(Function),
  );
  expect(lines).toHaveLength(9);
  const stamp = String.raw`^\S+Z pid ${process.pid} lervo \S+ `;
  expect(lines[0]).toMatch(new RegExp(`${stamp}preparation_cache_write_failed: .*file-reads`, "u"));
  expect(lines[1]).toMatch(
    new RegExp(`${stamp}preparation_cache_history_moved: .*author-histories`, "u"),
  );
  expect(lines[2]).toMatch(
    new RegExp(
      `${stamp}Rebuilt the generated knowledge of /work/shop forged line: 3 files .*\n$`,
      "u",
    ),
  );
  const untouched = "the generated knowledge of /work/shop forged line";
  expect(lines[3]).toMatch(
    new RegExp(`${stamp}knowledge_plan_blocked: .*${untouched} as it was, because its plan`, "u"),
  );
  expect(lines[4]).toMatch(
    new RegExp(`${stamp}knowledge_plan_stale: .*${untouched}, .* Detail: moved on\\.\n$`, "u"),
  );
  expect(lines[5]).toMatch(
    new RegExp(`${stamp}unclassified_failure: .*${untouched}, .* in about an hour\\.\n$`, "u"),
  );
  expect(lines[6]).toMatch(
    new RegExp(
      `${stamp}checkout_bundle_write_left: .*${untouched}, .*: state/apply-1-a, state/apply-2-b\\. .*\n$`,
      "u",
    ),
  );
  expect(lines[7]).toMatch(
    new RegExp(
      `${stamp}EACCES: .* left in /work/shop forged line, .* not known .* Detail: not allowed\\.\n$`,
      "u",
    ),
  );
  expect(lines[8]).toMatch(
    new RegExp(
      `${stamp}knowledge_lifecycle_recording_unkept: .*: no space left\\. .* /work/shop forged line\\.\n$`,
      "u",
    ),
  );
  for (const line of lines.slice(0, 2))
    expect(line).toMatch(
      /The next refresh prepares it again\. The repository is \/work\/shop forged line\.\n$/u,
    );
});
