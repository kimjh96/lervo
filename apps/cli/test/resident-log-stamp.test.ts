import { beforeEach, describe, expect, it, vi } from "vitest";

import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";
import type { ResidentActivity } from "@lervo/repository-knowledge-runtime";

import { runHostKnowledgeResidentsCommand } from "../src/knowledge-host-resident-command.js";
import { runKnowledgeWorkerCommand } from "../src/knowledge-worker-command.js";
import { residentLogStamper, stampedTextLine } from "../src/resident-log-stamp.js";

/** What each resident does while it runs: the test drives its cycle and failure callbacks. */
const resident = vi.hoisted(() => ({
  whileRunning: async () => {},
  storageFailure: null as Error | null,
}));

vi.mock("../src/cli-resident-record.js", () => ({
  asCliResident: async () => resident.whileRunning(),
}));
vi.mock("../src/knowledge-host-residents.js", () => ({
  startHostKnowledgeResidents: (input: {
    activity: ResidentActivity;
    onCycle: (root: string, result: unknown, cost: unknown) => void;
    onFailure: (root: string, error: unknown, subject: string) => void;
  }) => {
    resident.whileRunning = async () => {
      input.onCycle("/work/repo", { status: "processed" }, { gitProcesses: 1 });
      input.onFailure(
        "/work/repo",
        new RepositoryKnowledgeError("source_bytes_changed", "x"),
        "convergence",
      );
      await input.activity.cycle(async () =>
        input.onFailure("/work/repo", { code: "git_ignored_paths_unavailable" }, "health_refresh"),
      );
    };
    return async () => {};
  },
}));
vi.mock("@lervo/project-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/project-storage")>()),
  openProjectStorage: async () => {
    if (resident.storageFailure !== null) throw resident.storageFailure;
    return { paths: { repositoryRoot: "/work/repo" }, close: async () => {} };
  },
}));
vi.mock("../src/knowledge-convergence-ownership.js", () => ({
  createKnowledgeConvergenceOwnership: () => ({}),
  createKnowledgeConvergenceContinuity: () => ({}),
}));
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>()),
  localBaseKeeper: () => async () => {},
  startAutonomousKnowledgeWorker: (input: {
    activity: ResidentActivity;
    onCycle: (result: unknown) => void;
    onFailure: (error: unknown, subject: string) => void;
  }) => {
    resident.whileRunning = async () => {
      input.onCycle({ status: "processed" });
      input.onFailure(new RepositoryKnowledgeError("source_bytes_changed", "x"), "convergence");
      await input.activity.cycle(async () =>
        input.onFailure({ code: "git_ignored_paths_unavailable" }, "health_refresh"),
      );
    };
    return async () => {};
  },
}));

const times = ["2026-12-19T00:00:01.000Z", "2026-12-19T00:00:02.000Z", "2026-12-19T00:00:03.000Z"];

function captured() {
  const io = { cwd: "/work/repo", out: [] as string[], err: [] as string[] };
  return {
    io,
    port: {
      cwd: io.cwd,
      stdout: (message: string) => io.out.push(message),
      stderr: (message: string) => io.err.push(message),
    },
  };
}

const readLoad = () => [24.5, 20, 18];

function stamper() {
  let call = 0;
  return residentLogStamper({
    now: () => new Date(times[call++]!),
    pid: 4242,
    readVersion: () => "0.103.0",
  });
}

beforeEach(() => {
  resident.whileRunning = async () => {};
  resident.storageFailure = null;
});

const lead = `${times[0]} pid 4242 lervo 0.103.0 `;

describe("resident log stamp", () => {
  it("reads the version once and stamps each line with its own time", () => {
    const readVersion = vi.fn(() => "0.103.0");
    let call = 0;
    const stamp = residentLogStamper({
      now: () => new Date(times[call++]!),
      pid: 7,
      readVersion,
    });
    expect([stamp(), stamp()]).toEqual([
      { at: times[0], pid: 7, cliVersion: "0.103.0" },
      { at: times[1], pid: 7, cliVersion: "0.103.0" },
    ]);
    expect(readVersion).toHaveBeenCalledTimes(1);
  });

  it("writes an unreadable version as unknown instead of dropping it", () => {
    const stamp = residentLogStamper({
      now: () => new Date(times[0]!),
      pid: 7,
      readVersion: () => {
        throw new Error("invalid CLI package version");
      },
    })();
    expect(stamp.cliVersion).toBeNull();
    expect(stampedTextLine(stamp, "line\n")).toBe(`${times[0]} pid 7 lervo unknown line\n`);
  });
});

describe("host resident command (knowledge-host.log)", () => {
  it("stamps every cycle line and failure line with time, pid and CLI version", async () => {
    const { io, port } = captured();
    await expect(
      runHostKnowledgeResidentsCommand(["--watch"], port, { stamp: stamper(), readLoad }),
    ).resolves.toBe(0);
    expect(io.out).toHaveLength(1);
    expect(JSON.parse(io.out[0]!)).toMatchObject({
      at: times[0],
      pid: 4242,
      cliVersion: "0.103.0",
      repositoryRoot: "/work/repo",
      result: { status: "processed" },
      conditions: { loadAverage: 24.5, cycles: { running: 0, waiting: 0 } },
    });
    expect(io.err).toEqual([
      `${times[1]} pid 4242 lervo 0.103.0 Knowledge convergence failed in /work/repo: source_bytes_changed (x) [load 24.5, cycles running 0, waiting 0]\n`,
      `${times[2]} pid 4242 lervo 0.103.0 Repository health refresh failed in /work/repo: git_ignored_paths_unavailable [load 24.5, cycles running 1, waiting 0]\n`,
    ]);
  });

  // launchd restarts a refused start every few seconds into the same log.
  it.each([
    ["an unreadable configuration", ["--watch", "--config", "/nonexistent/lervo/host.json"]],
    ["a configuration flag without a path", ["--watch", "--config"]],
  ])("stamps the refused start line for %s", async (_case, args) => {
    const { io, port } = captured();
    await expect(runHostKnowledgeResidentsCommand(args, port, { stamp: stamper() })).resolves.toBe(
      1,
    );
    expect(io.out).toEqual([]);
    expect(io.err).toHaveLength(1);
    expect(io.err[0]).toMatch(
      /: Lervo could not read the configuration that --config names\.\nUsage: /u,
    );
    expect(io.err[0]!.startsWith(`${lead}knowledge_host_config_invalid: `)).toBe(true);
  });

  it("stamps the usage line of a refused argument", async () => {
    const { io, port } = captured();
    await expect(
      runHostKnowledgeResidentsCommand(["--watch", "--provider", "other"], port, {
        stamp: stamper(),
      }),
    ).resolves.toBe(1);
    expect(io.err).toHaveLength(1);
    expect(io.err[0]!.startsWith(`${lead}command_arguments_invalid: `)).toBe(true);
    expect(io.err[0]).toContain("\nUsage: lervo knowledge worker --watch --host");
  });
});

describe("repository resident command (knowledge worker --watch)", () => {
  it("stamps every cycle line and failure line with time, pid and CLI version", async () => {
    const { io, port } = captured();
    await expect(
      runKnowledgeWorkerCommand(["--watch", "--provider", "codex"], port, {
        stamp: stamper(),
        readLoad,
      }),
    ).resolves.toBe(0);
    expect(io.out.map((line) => JSON.parse(line))).toEqual([
      { at: times[0], pid: 4242, cliVersion: "0.103.0", result: { status: "processed" } },
    ]);
    expect(io.err).toEqual([
      `${times[1]} pid 4242 lervo 0.103.0 Knowledge convergence failed in /work/repo: source_bytes_changed (x) [load 24.5, cycles running 0, waiting 0]\n`,
      `${times[2]} pid 4242 lervo 0.103.0 Repository health refresh failed in /work/repo: git_ignored_paths_unavailable [load 24.5, cycles running 1, waiting 0]\n`,
    ]);
  });

  it("stamps the line of a resident that fails to start", async () => {
    resident.storageFailure = new Error("database is locked");
    const { io, port } = captured();
    await expect(
      runKnowledgeWorkerCommand(["--watch", "--provider", "codex"], port, { stamp: stamper() }),
    ).resolves.toBe(1);
    expect(io.out).toEqual([]);
    expect(io.err).toEqual([
      `${lead}knowledge_worker_failed: Knowledge worker failed. database is locked\n`,
    ]);
  });
});
