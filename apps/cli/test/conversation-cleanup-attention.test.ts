import { describe, expect, it } from "vitest";

import { conversationCleanupAttentionItems } from "../src/conversation-cleanup-attention.js";
import { emptyReport, type RemovedEntry } from "../src/conversation-cleanup-report.js";
import { locateGh } from "../src/gh-executable.js";

const observedAt = new Date("2026-12-01T12:00:00Z");

function removed(workspaceId: string, projectId: string, removedAt: string): RemovedEntry {
  return {
    workspaceId,
    projectId,
    title: `Title ${workspaceId}`,
    repositoryRoot: "/work/lervo",
    path: `/work/${workspaceId}`,
    branch: `lervo/${workspaceId}`,
    head: "0123456789abcdef0123456789abcdef01234567",
    branchDeleted: false,
    bytes: 100,
    workstreamCopy: null,
    removedAt,
    restore: "git worktree add",
  };
}

describe("conversationCleanupAttentionItems", () => {
  it("shows this project's removals the owner has not acknowledged, as one item", () => {
    const report = {
      ...emptyReport(1),
      acknowledgedAt: "2026-12-01T10:00:00Z",
      removed: [
        removed("wsp_seen", "prj_1", "2026-12-01T09:00:00Z"),
        removed("wsp_a", "prj_1", "2026-12-01T10:30:00Z"),
        removed("wsp_b", "prj_1", "2026-12-01T11:00:00Z"),
        removed("wsp_other", "prj_2", "2026-12-01T11:00:00Z"),
      ],
    };
    expect(
      conversationCleanupAttentionItems({ status: "read", report }, "prj_1", observedAt),
    ).toEqual([
      expect.objectContaining({
        kind: "conversations_cleaned",
        count: 2,
        bytesFreed: 200,
        titles: ["Title wsp_b", "Title wsp_a"],
        since: "2026-12-01T10:30:00Z",
        lastRemovedAt: "2026-12-01T11:00:00Z",
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
    // Acknowledged removals leave nothing to show.
    expect(
      conversationCleanupAttentionItems(
        { status: "read", report: { ...report, acknowledgedAt: "2026-12-01T11:30:00Z" } },
        "prj_1",
        observedAt,
      ),
    ).toEqual([]);
  });

  it("names each kept conversation of the project and each cause once", () => {
    const report = {
      ...emptyReport(1),
      kept: [
        {
          workspaceId: "wsp_env",
          projectId: "prj_1",
          title: "Keep the env",
          path: "/work/env",
          reason: "ignored_files" as const,
          bytes: 10,
          since: "2026-11-30T00:00:00Z",
        },
      ],
      notices: {
        gh_missing: {
          since: "2026-11-30T00:00:00Z",
          lastSeenAt: observedAt.toISOString(),
          detail: null,
        },
      },
    };
    expect(
      conversationCleanupAttentionItems({ status: "read", report }, "prj_1", observedAt),
    ).toEqual([
      expect.objectContaining({
        kind: "conversations_unrecoverable",
        workspaceId: "wsp_env",
        path: "/work/env",
        reason: "ignored_files",
        requiresUserAction: false,
      }),
      expect.objectContaining({
        kind: "conversation_cleanup_degraded",
        cause: "gh_missing",
        state: "credentials_missing",
        requiresUserAction: false,
      }),
    ]);
  });

  it("asks the owner about a report it cannot read, and shows nothing before any sweep", () => {
    expect(
      conversationCleanupAttentionItems({ status: "unreadable" }, "prj_1", observedAt),
    ).toEqual([
      expect.objectContaining({
        kind: "conversation_cleanup_degraded",
        cause: "report_unreadable",
        state: "action_required",
        requiresUserAction: true,
      }),
    ]);
    expect(conversationCleanupAttentionItems({ status: "absent" }, "prj_1", observedAt)).toEqual(
      [],
    );
  });
});

describe("locateGh", () => {
  it("finds gh in an install directory a service PATH leaves out", async () => {
    const executables = new Set(["/opt/homebrew/bin/gh"]);
    await expect(
      locateGh({
        searchPath: "/usr/bin:/bin",
        home: "/Users/owner",
        isExecutable: async (path) => executables.has(path),
      }),
    ).resolves.toBe("/opt/homebrew/bin/gh");
  });

  it("prefers the process PATH, and answers null when no directory has gh", async () => {
    await expect(
      locateGh({
        searchPath: "/custom/bin:/usr/bin",
        home: "/Users/owner",
        isExecutable: async (path) => path === "/custom/bin/gh" || path === "/opt/homebrew/bin/gh",
      }),
    ).resolves.toBe("/custom/bin/gh");
    await expect(
      locateGh({ searchPath: "", home: "/Users/owner", isExecutable: async () => false }),
    ).resolves.toBeNull();
  });
});
