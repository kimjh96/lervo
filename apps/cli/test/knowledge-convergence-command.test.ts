import { afterEach, expect, it, vi } from "vitest";

import { runKnowledgeConvergenceCommand } from "../src/knowledge-convergence-command.js";

const ports = vi.hoisted(() => ({
  open: vi.fn(),
  inspect: vi.fn(),
  read: vi.fn(),
  slot: vi.fn(),
  steps: vi.fn(),
  manifest: vi.fn(),
}));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  openReadOnlyProjectStorage: ports.open,
}));
vi.mock("@lervo/project", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadProjectManifest: ports.manifest,
}));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  inspectAutonomousKnowledgeStatus: ports.inspect,
  readAutonomousKnowledgeStatus: ports.read,
  readFullCycleSlot: ports.slot,
  maintenanceStepsStatus: ports.steps,
}));
afterEach(() => vi.resetAllMocks());

const sentence = "Lervo could not read the state of knowledge convergence.";

it("closes inspection storage and reports the typed source stop without private error details", async () => {
  const close = vi.fn().mockResolvedValue(undefined);
  ports.open.mockResolvedValue({ close });
  ports.inspect.mockRejectedValue(
    Object.assign(new Error("Private source /home/user/project and native diagnostic"), {
      code: "knowledge_source_kind_unsupported",
    }),
  );
  const stderr: string[] = [];
  const stdout: string[] = [];
  expect(
    await runKnowledgeConvergenceCommand(["inspect"], {
      cwd: "/fixture",
      stdout: (value) => stdout.push(value),
      stderr: (value) => stderr.push(value),
    }),
  ).toBe(1);
  expect(close).toHaveBeenCalledOnce();
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([`knowledge_source_kind_unsupported: ${sentence}\n`]);
});

it.each([
  [new Error("Private open failure"), "knowledge_inspection_failed"],
  [{ code: "/private/source", message: "secret" }, "knowledge_inspection_failed"],
  [Object.assign(new Error("ENOENT: /private/source"), { code: "ENOENT" }), "ENOENT"],
])(
  "answers JSON for the storage-open failure %# with its public code and no private words",
  async (error, code) => {
    ports.open.mockRejectedValue(error);
    const stdout: string[] = [];
    const stderr: string[] = [];
    expect(
      await runKnowledgeConvergenceCommand(["inspect", "--json"], {
        cwd: "/fixture",
        stdout: (value) => stdout.push(value),
        stderr: (value) => stderr.push(value),
      }),
    ).toBe(1);
    expect(ports.inspect).not.toHaveBeenCalled();
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(""))).toEqual({
      schemaVersion: 1,
      status: "failed",
      error: { code, message: sentence },
    });
  },
);

it("serves metadata status without opening canonical event storage or calling authoritative inspection", async () => {
  ports.manifest.mockResolvedValue({ projectId: "prj_fast" });
  const observed = {
    baselineCurrent: false,
    outstanding: null,
    observation: { coverage: "unknown" },
  };
  ports.read.mockResolvedValue(observed);
  ports.slot.mockResolvedValue({ status: "free" });
  const maintenanceSteps = {
    status: "read",
    steps: [{ step: "freshness", lastRanAt: null, waitingSince: "2026-12-29T07:53:40.000Z" }],
  };
  ports.steps.mockResolvedValue(maintenanceSteps);
  const output: string[] = [];
  expect(
    await runKnowledgeConvergenceCommand(["status", "--json"], {
      cwd: "/fixture",
      stdout: (value) => output.push(value),
      stderr: () => {
        throw new Error("Unexpected error");
      },
    }),
  ).toBe(0);
  expect(JSON.parse(output[0]!)).toEqual({
    ...observed,
    maintenanceSteps,
    hostCycleSlot: { status: "free" },
  });
  expect(ports.read).toHaveBeenCalledOnce();
  expect(ports.open).not.toHaveBeenCalled();
  expect(ports.inspect).not.toHaveBeenCalled();
});
