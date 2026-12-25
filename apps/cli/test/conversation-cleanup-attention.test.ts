import { describe, expect, it } from "vitest";

import { conversationCleanupAttentionItems } from "../src/conversation-cleanup-attention.js";
import { emptyReport, type RemovedEntry } from "../src/conversation-cleanup-report-shape.js";

const observedAt = new Date("2026-12-01T12:00:00Z");

function removed(workspaceId: string, projectId: string, removedAt: string): RemovedEntry {
  return {
    workspaceId,
    projectId,
    title: `Title ${workspaceId}`,
    removedAt,
    worktrees: [],
    restore: ["git worktree add"],
  };
}

const pruned = (branch: string, projectId: string, prunedAt: string) => ({
  repositoryRoot: "/repo",
  projectId,
  branch,
  commit: "a".repeat(40),
  ref: `refs/lervo/pruned/${branch}`,
  prunedAt,
  restore: `git -C /repo branch ${branch} ${"a".repeat(40)}`,
});

describe("conversationCleanupAttentionItems", () => {
  it("tells the owner how many of Lervo's own branches it deleted, also with no conversation closed", () => {
    const report = {
      ...emptyReport(),
      acknowledgedAt: "2026-12-01T10:00:00Z",
      prunedBranches: [
        pruned("lervo/seen-abc123", "prj_1", "2026-12-01T09:00:00Z"),
        pruned("lervo/landed-abc124", "prj_1", "2026-12-01T10:30:00Z"),
        pruned("lervo/other-abc125", "prj_2", "2026-12-01T10:30:00Z"),
      ],
    };
    const [item] = conversationCleanupAttentionItems(
      { status: "read", report },
      "prj_1",
      observedAt,
    );
    expect(item).toMatchObject({
      kind: "conversations_cleaned",
      count: 0,
      prunedBranches: 1,
      since: "2026-12-01T10:30:00Z",
      lastRemovedAt: "2026-12-01T10:30:00Z",
      requiresUserAction: false,
    });
    expect(item!.instruction).toContain("deleted 1 branch of its own");
    expect(item!.instruction).not.toContain("closed");
  });

  it("says how many worktrees inside places closed, and never that a conversation did", () => {
    const worktree = (path: string) => ({
      repositoryRoot: "/repo",
      path,
      branch: null,
      head: "a".repeat(40),
      headRef: "refs/lervo/closed/wsp_a/1",
    });
    const report = {
      ...emptyReport(),
      removed: [
        {
          ...removed("wsp_a", "prj_1", "2026-12-01T10:30:00Z"),
          insidePlace: true as const,
          worktrees: [worktree("/place/one"), worktree("/place/two")],
        },
      ],
    };
    const [item] = conversationCleanupAttentionItems(
      { status: "read", report },
      "prj_1",
      observedAt,
    );
    expect(item).toMatchObject({ count: 0, titles: [], insideWorktrees: 2 });
    expect(item!.instruction).toContain("Lervo closed 2 worktrees agents made inside their places");
    expect(item!.instruction).not.toContain("of this project closed");
  });

  it("shows this project's removals the owner has not acknowledged, as one item", () => {
    const report = {
      ...emptyReport(),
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

  it("names each kept conversation of the project", () => {
    const report = {
      ...emptyReport(),
      kept: [
        {
          workspaceId: "wsp_env",
          projectId: "prj_1",
          title: "Keep the env",
          path: "/work/env",
          closed: true,
          reason: "ignored_files" as const,
          since: "2026-11-30T00:00:00Z",
        },
      ],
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
    ]);
  });

  it("asks the owner about a report it cannot read, and shows nothing before any is closed", () => {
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
