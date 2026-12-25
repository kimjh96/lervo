import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ignoredPathsMissSentence,
  repositorySnapshotGitIgnoredPaths,
} from "../src/repository-snapshot-git-ignored.js";

const ports = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("../src/repository-snapshot-git-run.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/repository-snapshot-git-run.js")>()),
  runSnapshotGit: ports.execute,
}));
beforeEach(() => vi.resetAllMocks());

describe("Git ignored-path availability", () => {
  /** The probe and the listing start together, so each answers by its own arguments. */
  function answer(probe: unknown, listing: unknown) {
    ports.execute.mockImplementation(async (args: string[]) =>
      args.includes("rev-parse") ? probe : listing,
    );
  }

  it("ignores a failed listing outside a work tree, as before", async () => {
    answer(
      Promise.reject({
        code: 128,
        stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
      }),
      Promise.reject({ code: 128 }),
    );
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "available",
      paths: new Set(),
    });
  });

  it("starts the listing with the probe and stops it when the probe rules it out", async () => {
    let listingSignal: AbortSignal | undefined;
    let releaseProbe!: (value: unknown) => void;
    ports.execute.mockImplementation((args: string[], options: { signal?: AbortSignal }) => {
      if (args.includes("rev-parse")) return new Promise((done) => (releaseProbe = done));
      listingSignal = options.signal;
      return new Promise(() => undefined);
    });
    const result = repositorySnapshotGitIgnoredPaths("/repository");
    // The listing is already running while the probe is still out.
    expect(listingSignal?.aborted).toBe(false);
    releaseProbe("false\n");
    expect(await result).toEqual({ status: "unavailable", miss: { cause: "not_a_work_tree" } });
    expect(listingSignal?.aborted).toBe(true);
  });

  it.each([
    ["", 0],
    ["\n", 0],
    ["maybe\n", 5],
  ])("does not read the answer %j as outside a work tree", async (probe, stdoutBytes) => {
    answer(probe, "");
    const result = await repositorySnapshotGitIgnoredPaths("/repository");
    const miss = { cause: "unexpected_answer", command: "work_tree_probe", stdoutBytes } as const;
    expect(result).toEqual({ status: "unavailable", miss });
    expect(ignoredPathsMissSentence(miss)).toBe(
      `git rev-parse --is-inside-work-tree exited with 0 but answered neither true nor false (${stdoutBytes} bytes)`,
    );
  });

  it("keeps an exit code Git reached before the stop apart from a timeout", async () => {
    answer("true\n", Promise.reject({ code: 129, killed: true, stderr: "" }));
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toMatchObject({
      miss: { cause: "git_failed", exitCode: 129 },
    });
  });

  it("retains an empty successful listing as available", async () => {
    answer("true\n", "");
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "available",
      paths: new Set(),
    });
  });

  it("does not turn an ignored-path subprocess timeout into an empty set", async () => {
    answer("true\n", Promise.reject({ killed: true, signal: "SIGTERM" }));
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "unavailable",
      miss: {
        cause: "timed_out",
        command: "ignored_listing",
        limitMs: 10_000,
        limitedBy: "git_limit",
      },
    });
  });

  it("tells a timeout the snapshot deadline cut short from one at Git's own limit", async () => {
    answer("true\n", Promise.reject({ killed: true, signal: "SIGTERM" }));
    const result = await repositorySnapshotGitIgnoredPaths("/repository", performance.now() + 100);
    expect(result).toMatchObject({
      status: "unavailable",
      miss: { cause: "timed_out", command: "ignored_listing", limitedBy: "deadline" },
    });
  });

  it("keeps output over the bound apart from a timeout, though Node kills both", async () => {
    answer("true\n", Promise.reject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }));
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "unavailable",
      miss: {
        cause: "output_over_bound",
        command: "ignored_listing",
        limitBytes: 64 * 1024 * 1024,
      },
    });
  });

  it("names how a failing listing ended without carrying Git's text", async () => {
    answer("true\n", Promise.reject({ code: 129, stderr: "fatal: private/path\n" }));
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "unavailable",
      miss: {
        cause: "git_failed",
        command: "ignored_listing",
        exitCode: 129,
        signal: null,
        stderrBytes: 20,
      },
    });
  });

  it("bounds both subprocess timeouts by the remaining snapshot deadline", async () => {
    answer("true\n", "out/\0");
    const deadline = performance.now() + 100;
    const result = await repositorySnapshotGitIgnoredPaths("/repository", deadline);
    expect(result).toEqual({ status: "available", paths: new Set(["out/"]) });
    for (const call of ports.execute.mock.calls) {
      expect(call[1].limitMs).toBeGreaterThan(0);
      expect(call[1].limitMs).toBeLessThanOrEqual(100);
    }
  });

  it.each([
    [{ code: "ENOENT" }, { cause: "unstartable", command: "work_tree_probe", code: "ENOENT" }],
    [
      { code: "spawn failed: /private/path" },
      { cause: "unstartable", command: "work_tree_probe", code: "unknown" },
    ],
    [
      { code: 128, stderr: "fatal: not a git repository: /private/missing\n" },
      {
        cause: "git_failed",
        command: "work_tree_probe",
        exitCode: 128,
        signal: null,
        stderrBytes: 46,
      },
    ],
    [
      { code: 128, stderr: "fatal: detected dubious ownership\n" },
      {
        cause: "git_failed",
        command: "work_tree_probe",
        exitCode: 128,
        signal: null,
        stderrBytes: 34,
      },
    ],
    [
      { code: null, signal: "SIGKILL", stderr: "" },
      {
        cause: "git_failed",
        command: "work_tree_probe",
        exitCode: null,
        signal: "SIGKILL",
        stderrBytes: 0,
      },
    ],
  ])("keeps unavailable probes closed and says why", async (error, miss) => {
    ports.execute.mockRejectedValue(error);
    expect(await repositorySnapshotGitIgnoredPaths("/repository")).toEqual({
      status: "unavailable",
      miss,
    });
  });
});
