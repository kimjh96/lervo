import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import type { RetiredChanges } from "../src/retired-workspace-changes.js";
import type { WorkspaceStartOptions } from "../src/workspace-launch-service.js";
import { restoreRetiredWorkspace, type WorkspaceRestorePorts } from "../src/workspace-restore.js";
import type { WorkspaceStartResult } from "../src/workspace-start.js";

const retired: HostedLaunchRecord = {
  schemaVersion: 1,
  workspaceId: "wsp_old",
  sessionId: "11111111-1111-4111-8111-111111111111",
  provider: "claude",
  projectId: "prj_1",
  branch: "lervo/fix-the-build-1a2b3c",
  conversationMode: "native",
  argumentDigest: "sha256:a",
  settingsDigest: null,
  mcpConfigDigest: null,
  preparedAt: "2026-11-28T00:00:00.000Z",
  agentId: "agt_noel",
  participants: ["agt_noel", "agt_eren"],
  questions: true,
};

const started: WorkspaceStartResult = {
  schemaVersion: 1,
  status: "started",
  workspaceId: "wsp_new",
  workstreamId: "wks_new",
  projectId: "prj_1",
  branch: "lervo/fix-the-build-4d5e6f",
  sessionId: "22222222-2222-4222-8222-222222222222",
  provider: "claude",
  launch: {
    program: "/opt/claude",
    arguments: [],
    environment: {},
    workingDirectory: "/wt/new",
    mode: "native",
    initialInput: null,
    environmentRemove: [],
    settingsFile: null,
    systemPromptFile: null,
  },
  hostedEvents: "recorded",
};

function ports(overrides: Partial<WorkspaceRestorePorts> = {}) {
  const starts: WorkspaceStartOptions[] = [];
  const kept: RetiredChanges = { status: "kept", commit: "c".repeat(40), parent: "p".repeat(40) };
  const value: WorkspaceRestorePorts = {
    latestLaunch: async (id) => (id === retired.workspaceId ? retired : null),
    repositoryRoot: async () => "/repo",
    openWorktree: async () => null,
    readKeptChanges: async () => kept,
    ownerTitle: async () => null,
    start: async (options) => {
      starts.push(options);
      return started;
    },
    ...overrides,
  };
  return { value, starts };
}

describe("restoring a retired workspace", () => {
  it("starts a new workspace at the kept commit's parent and names where it came from", async () => {
    const { value, starts } = ports();
    const result = await restoreRetiredWorkspace("wsp_old", value);
    expect(result).toEqual({ ...started, restoredFrom: "wsp_old" });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      repository: "prj_1",
      provider: "claude",
      mode: "native",
      title: "fix the build",
      participants: ["agt_noel", "agt_eren"],
      questions: true,
      restore: { commit: "c".repeat(40), parent: "p".repeat(40) },
    });
    expect(starts[0]!.instruction).toContain("wsp_old");
    expect(starts[0]!.instruction).toContain("git status");
  });

  it("keeps the owner's title, and falls back when the branch names no words", async () => {
    const titled = ports({ ownerTitle: async () => "Payment retries" });
    await restoreRetiredWorkspace("wsp_old", titled.value);
    expect(titled.starts[0]!.title).toBe("Payment retries");
    const plain = ports({
      latestLaunch: async () => ({ ...retired, branch: "lervo/work-1a2b3c" }),
    });
    await restoreRetiredWorkspace("wsp_old", plain.value);
    expect(plain.starts[0]!.title).toBe("Restored work");
  });

  it("refuses an unknown, still open, pruned, or unreadable workspace before it starts anything", async () => {
    const refusals: [Partial<WorkspaceRestorePorts>, string][] = [
      [{ latestLaunch: async () => null }, "workspace_not_found"],
      [{ repositoryRoot: async () => null }, "workspace_not_found"],
      [{ openWorktree: async () => "/wt/old" }, "workspace_not_retired"],
      [{ readKeptChanges: async () => ({ status: "missing" }) }, "retired_changes_missing"],
      [{ readKeptChanges: async () => ({ status: "unreadable" }) }, "retired_changes_unreadable"],
    ];
    for (const [override, code] of refusals) {
      const { value, starts } = ports(override);
      await expect(restoreRetiredWorkspace("wsp_old", value)).rejects.toMatchObject({ code });
      expect(starts, code).toHaveLength(0);
    }
  });

  it("reports a failed workspace stage as Git's, at the step that failed", async () => {
    const failing = (cause: string) =>
      ports({
        start: async () => {
          throw new CommandFailure("workspace_start_failed", "failed", {
            stage: "workspace",
            cause,
            rolledBack: true,
          });
        },
      }).value;
    await expect(
      restoreRetiredWorkspace("wsp_old", failing("retired_changes_not_restored")),
    ).rejects.toMatchObject({
      code: "git_failed",
      details: { stage: "changes", rolledBack: true },
    });
    await expect(
      restoreRetiredWorkspace("wsp_old", failing("command_failed")),
    ).rejects.toMatchObject({ code: "git_failed", details: { stage: "workspace" } });
    const launch = ports({
      start: async () => {
        throw new CommandFailure("workspace_start_failed", "failed", { stage: "launch" });
      },
    }).value;
    await expect(restoreRetiredWorkspace("wsp_old", launch)).rejects.toMatchObject({
      code: "workspace_start_failed",
      details: { stage: "launch" },
    });
  });
});
