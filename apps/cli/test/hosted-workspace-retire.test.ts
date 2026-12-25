import { describe, expect, it } from "vitest";

import type { WorktreeState } from "../src/conversation-worktree-state.js";
import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import { readLeftWorktrees } from "../src/hosted-workspace-left-worktrees.js";
import {
  closeUnusedPlace,
  retireHostedWorkspace,
  type WorkspaceRetireEffects,
} from "../src/hosted-workspace-retire.js";
import { NestedRepositoryChanges } from "../src/retired-workspace-changes.js";

const launch: HostedLaunchRecord = {
  schemaVersion: 1,
  workspaceId: "wsp_a",
  sessionId: "session-a",
  provider: "claude",
  projectId: "prj_1",
  branch: "lervo/fix-the-build-1a2b3c",
  conversationMode: "native",
  argumentDigest: "sha256:x",
  settingsDigest: null,
  mcpConfigDigest: null,
  preparedAt: "2026-11-24T00:00:00Z",
};

const REMOVE: WorktreeState = { kind: "remove", carry: [], commits: [] };
const open = (
  reason: "uncommitted_changes" | "not_checked" | "operation_in_progress",
): WorktreeState => ({ kind: "open", reason });
const leave: WorktreeState = { kind: "leave", reason: "ignored_files" };

/** Fake effects that record each change; `state` sets what the checks report. */
function effects(state: {
  launch?: HostedLaunchRecord | null;
  worktree?: string | null;
  inUse?: boolean;
  changes?: boolean;
  branch?: boolean;
  merged?: boolean;
  /** Whether another worktree has the branch checked out. */
  checkedOut?: boolean;
  /** The conversation's refusal before anything is removed, such as a pending integration. */
  pending?: boolean;
  /** The worktree the conversation's record names, when the one Lervo made is gone. */
  conversationWorktree?: string;
  /** Whether keeping a copy of the changes fails, or finds a nested repository's work. */
  keepFails?: boolean | "nested";
  /** Whether a process starts in the worktree while the copy is made. */
  usedAfterKeep?: boolean;
  /** How many checks see a process still leaving the worktree before it is gone. */
  leavingChecks?: number;
  /** The member workspaces of each conversation (ADR-0661). */
  members?: Record<string, string[]>;
  /** Whether the conversation's work has ended; a list answers one check after the other. */
  finished?: boolean | boolean[];
  /** What each look at a worktree finds, one after the other; it may go once they run out. */
  states?: WorktreeState[];
  /** Whether Git refuses to remove the worktree, or only the one at that path. */
  removeFails?: boolean | string;
  /** The worktree of a member's branch, when it is not the conversation's own. */
  memberWorktree?: string;
  /** The folders of each branch that stand where Lervo makes none. */
  elsewhere?: Record<string, string[]>;
  /** Whether Lervo's own files do not move out of the worktree. */
  carryFails?: boolean;
  /** Whether ending the conversation's claims fails. */
  releaseFails?: boolean;
  /** Whether what was said on the open work cannot be kept. */
  wordsFail?: boolean;
  /** Whether handing the work on fails. */
  leaveFails?: boolean;
  membersForgotten?: boolean;
}) {
  let kept = false;
  let leaving = state.leavingChecks ?? 0;
  const changes: string[] = [];
  const reports: string[] = [];
  const checks: string[] = [];
  const port: WorkspaceRetireEffects = {
    latestLaunch: async (workspaceId) =>
      state.members?.[launch.workspaceId]?.includes(workspaceId) === true
        ? { ...launch, workspaceId, branch: "lervo/machining-fix-abc123", room: launch.workspaceId }
        : state.launch === undefined
          ? launch
          : state.launch,
    sessionsOf: async () => ["session-a", "session-b"],
    membersForgotten: async () => state.membersForgotten === true,
    membersOf: async (workspaceId) => state.members?.[workspaceId] ?? [],
    repositoryRoot: async (projectId) => (projectId === "prj_1" ? "/repo" : null),
    worktreeOf: async (_root, branch) =>
      branch !== launch.branch && state.memberWorktree !== undefined
        ? state.memberWorktree
        : state.worktree === undefined
          ? "/repo-wt/fix"
          : state.worktree,
    worktreesElsewhere: async (_root, branch) => state.elsewhere?.[branch] ?? [],
    inUse: async () =>
      (state.inUse ?? false) || (kept && state.usedAfterKeep === true) || leaving-- > 0,
    hasChanges: async () => state.changes ?? false,
    keepChanges: async (_root, _worktree, workspaceId) => {
      if (state.keepFails === "nested") throw new NestedRepositoryChanges(["vendor/lib"]);
      if (state.keepFails === true) throw new Error("git failed");
      kept = true;
      changes.push(`kept ${workspaceId}`);
      return { ref: `refs/lervo/retired-changes/${workspaceId}`, restore: "git worktree add" };
    },
    removeWorktree: async (_root, worktree, force) => {
      if (state.removeFails === true || state.removeFails === worktree)
        throw new Error("git refused");
      changes.push(`worktree ${worktree}${force ? " --force" : ""}`);
    },
    branchExists: async () => state.branch ?? true,
    branchCheckedOut: async () => state.checkedOut ?? false,
    branchMerged: async () => state.merged ?? true,
    deleteBranch: async (_root, branch) => void changes.push(`branch ${branch}`),
    removeSessionSettings: async (ids) => void changes.push(`settings ${ids.join(",")}`),
    markRetired: async (workspaceId) => void changes.push(`retired ${workspaceId}`),
    conversation: {
      assertRetirable: async () => {
        if (state.pending === true)
          throw Object.assign(new Error("pending"), { code: "workspace_integration_pending" });
      },
      worktreeOf: async () => state.conversationWorktree ?? null,
      holds: async (_root, conversationId) => async () => {
        if (state.releaseFails === true) throw new Error("the store does not write");
        changes.push(`released ${conversationId}`);
      },
      retire: async (_root, conversationId) => void changes.push(`conversation ${conversationId}`),
    },
    closing: {
      assertFinished: async () => {
        const now = Array.isArray(state.finished) ? state.finished.shift() : state.finished;
        if (now !== true)
          throw Object.assign(new Error("open work"), { code: "conversation_not_finished" });
      },
      state: async (worktree, uncommitted = "open") => {
        checks.push(uncommitted === "open" ? worktree : `${worktree} ${uncommitted}`);
        return state.states?.shift() ?? REMOVE;
      },
      title: async () => "Fix the build",
      keepWords: async () => {
        if (state.wordsFail === true)
          throw Object.assign(new Error("not kept"), { code: "conversation_not_recorded" });
      },
      kept: async (_launch, { reason, closed, agentLeft }) =>
        void reports.push(
          `${closed ? "left" : "open"} ${reason}${agentLeft === true ? " by its agent" : ""}`,
        ),
      notOpen: async () => void reports.push("not open"),
      closing: async (_launch, { worktree, carry, commits }, remove) => {
        if (state.carryFails === true)
          throw Object.assign(new Error("not carried"), { code: "worktree_files_not_carried" });
        changes.push(
          `recorded ${worktree}${carry.length === 0 ? "" : ` carrying ${carry.join(",")}`}${commits.length === 0 ? "" : ` keeping ${commits.join(",")}`}`,
        );
        try {
          await remove();
          return "removed";
        } catch (refusal) {
          changes.push(`forgot ${worktree}`);
          return { refusal };
        }
      },
      leave: async (_root, { workspaceId }) => {
        if (state.leaveFails === true) throw new Error("the store does not write");
        reports.push(`handed on ${workspaceId}`);
      },
    },
  };
  return { port, changes, reports, checks };
}

describe("retiring a hosted workspace", () => {
  it("retires each member workspace before its conversation (ADR-0661)", async () => {
    const { port, changes } = effects({
      members: { [launch.workspaceId]: ["wsp_member"] },
      worktree: null,
    });
    await retireHostedWorkspace(launch.workspaceId, port);
    expect(changes.indexOf("conversation wsp_member")).toBeGreaterThanOrEqual(0);
    expect(changes.indexOf("conversation wsp_member")).toBeLessThan(
      changes.indexOf(`conversation ${launch.workspaceId}`),
    );
  });

  it("removes the clean worktree, the merged branch, and every session's settings", async () => {
    const { port, changes } = effects({});
    await expect(retireHostedWorkspace("wsp_a", port)).resolves.toEqual({
      workspaceId: "wsp_a",
      worktree: "removed",
      branch: "deleted",
    });
    expect(changes).toEqual([
      "worktree /repo-wt/fix",
      "conversation wsp_a",
      "branch lervo/fix-the-build-1a2b3c",
      "settings session-a,session-b",
      "retired wsp_a",
    ]);
  });

  it("keeps a branch with commits the default branch lacks, or one Lervo did not create", async () => {
    const unmerged = effects({ merged: false });
    await expect(retireHostedWorkspace("wsp_a", unmerged.port)).resolves.toMatchObject({
      branch: "kept",
    });
    expect(unmerged.changes.some((change) => change.startsWith("branch"))).toBe(false);
    const foreign = effects({ launch: { ...launch, branch: "main" } });
    await expect(retireHostedWorkspace("wsp_a", foreign.port)).resolves.toMatchObject({
      branch: "kept",
    });
    expect(foreign.changes.some((change) => change.startsWith("branch"))).toBe(false);
  });

  it("refuses, changing nothing, while a process runs in it or it holds changes", async () => {
    for (const [state, code] of [
      [{ inUse: true }, "workspace_in_use"],
      [{ changes: true }, "workspace_has_changes"],
      [{ pending: true }, "workspace_integration_pending"],
    ] as const) {
      const { port, changes } = effects(state);
      await expect(retireHostedWorkspace("wsp_a", port, { leaveWaitMs: 20 })).rejects.toMatchObject(
        { code },
      );
      expect(changes).toEqual([]);
    }
  });

  it("waits for a stopped session's last processes to leave before it removes the worktree", async () => {
    const { port, changes } = effects({ leavingChecks: 2 });
    await retireHostedWorkspace("wsp_a", port, { leaveWaitMs: 2000 });
    expect(changes).toContain("worktree /repo-wt/fix");
  });

  it("removes a worktree with its changes only when asked, after keeping a copy of them", async () => {
    const { port, changes } = effects({ changes: true });
    await expect(retireHostedWorkspace("wsp_a", port, { discardChanges: true })).resolves.toEqual({
      workspaceId: "wsp_a",
      worktree: "removed",
      branch: "deleted",
      keptChanges: { ref: "refs/lervo/retired-changes/wsp_a", restore: "git worktree add" },
    });
    expect(changes.slice(0, 2)).toEqual(["kept wsp_a", "worktree /repo-wt/fix --force"]);

    // A clean worktree keeps nothing and is never forced, even when asked.
    const clean = effects({});
    await expect(
      retireHostedWorkspace("wsp_a", clean.port, { discardChanges: true }),
    ).resolves.not.toHaveProperty("keptChanges");
    expect(clean.changes[0]).toBe("worktree /repo-wt/fix");

    // Without a copy, nothing is removed.
    const failing = effects({ changes: true, keepFails: true });
    await expect(
      retireHostedWorkspace("wsp_a", failing.port, { discardChanges: true }),
    ).rejects.toMatchObject({ code: "workspace_changes_not_kept" });
    expect(failing.changes).toEqual([]);

    // A nested repository's work refuses with its own code, and removes nothing.
    const nested = effects({ changes: true, keepFails: "nested" });
    await expect(
      retireHostedWorkspace("wsp_a", nested.port, { discardChanges: true }),
    ).rejects.toMatchObject({ code: "workspace_nested_repository" });
    expect(nested.changes).toEqual([]);

    // A process that started while the copy was made refuses before the forced remove.
    const late = effects({ changes: true, usedAfterKeep: true });
    await expect(
      retireHostedWorkspace("wsp_a", late.port, { discardChanges: true }),
    ).rejects.toMatchObject({ code: "workspace_in_use" });
    expect(late.changes).toEqual(["kept wsp_a"]);

    // A process in the worktree still refuses first.
    const used = effects({ changes: true, inUse: true });
    await expect(
      retireHostedWorkspace("wsp_a", used.port, { discardChanges: true, leaveWaitMs: 20 }),
    ).rejects.toMatchObject({ code: "workspace_in_use" });
    expect(used.changes).toEqual([]);
  });

  it.each([
    [leave, "workspace_holds_only_copy"],
    [open("operation_in_progress"), "workspace_holds_only_copy"],
    [open("not_checked"), "workspace_holds_only_copy"],
    [open("uncommitted_changes"), "workspace_has_changes"],
  ])(
    "refuses what the close of a finished conversation keeps, %o (ADR-0867)",
    async (state, code) => {
      const clean = effects({ states: [state] });
      await expect(retireHostedWorkspace("wsp_a", clean.port)).rejects.toMatchObject({ code });
      expect([clean.changes, clean.reports]).toEqual([[], []]);
      // Also with its changes, before a copy of them is made.
      const changed = effects({ changes: true, states: [state] });
      await expect(
        retireHostedWorkspace("wsp_a", changed.port, { discardChanges: true }),
      ).rejects.toMatchObject({ code });
      expect(changed.changes).toEqual([]);
      expect(changed.checks).toEqual(["/repo-wt/fix copied"]);
    },
  );

  it("records and carries out what Git ignores before the worktree goes (ADR-0867)", async () => {
    const states: WorktreeState[] = [{ ...REMOVE, carry: [".env"] }];
    const { port, changes } = effects({ changes: true, states });
    await retireHostedWorkspace("wsp_a", port, { discardChanges: true });
    expect(changes.slice(0, 3)).toEqual([
      "kept wsp_a",
      "recorded /repo-wt/fix carrying .env",
      "worktree /repo-wt/fix --force",
    ]);
  });

  it("keeps commits only the worktree's reflog reaches, also with nothing to carry", async () => {
    const states: WorktreeState[] = [{ ...REMOVE, commits: ["c1"] }];
    const { port, changes } = effects({ states });
    await retireHostedWorkspace("wsp_a", port);
    expect(changes.slice(0, 2)).toEqual([
      "recorded /repo-wt/fix keeping c1",
      "worktree /repo-wt/fix",
    ]);
  });

  it("puts what it carried back when Git does not remove the worktree", async () => {
    const states: WorktreeState[] = [{ ...REMOVE, carry: [".env"] }];
    const { port, changes } = effects({ states, removeFails: true });
    await expect(retireHostedWorkspace("wsp_a", port)).rejects.toThrow("git refused");
    expect(changes).toEqual(["recorded /repo-wt/fix carrying .env", "forgot /repo-wt/fix"]);
  });

  it("removes nothing when what Git ignores does not move out", async () => {
    const states: WorktreeState[] = [{ ...REMOVE, carry: [".env"] }];
    const { port, changes } = effects({ states, carryFails: true });
    await expect(retireHostedWorkspace("wsp_a", port)).rejects.toMatchObject({
      code: "worktree_files_not_carried",
    });
    expect(changes).toEqual([]);
  });

  it("finishes an earlier retirement when the worktree is already gone", async () => {
    const { port, changes } = effects({ worktree: null, branch: false });
    await expect(retireHostedWorkspace("wsp_a", port)).resolves.toEqual({
      workspaceId: "wsp_a",
      worktree: "absent",
      branch: "absent",
    });
    expect(changes).toEqual([
      "conversation wsp_a",
      "settings session-a,session-b",
      "retired wsp_a",
    ]);
  });

  it("names a folder the conversation last worked in elsewhere, and removes nothing", async () => {
    for (const finished of [false, true]) {
      const elsewhere = { worktree: null, conversationWorktree: "/own/fix", finished: true };
      const { port, changes, reports } = effects(elsewhere);
      await expect(retireHostedWorkspace("wsp_a", port, { finished })).rejects.toMatchObject({
        code: "workspace_worktree_unresolved",
        details: { path: "/own/fix" },
      });
      expect(changes).toEqual([]);
      expect(reports).toEqual(finished ? ["open not_removed"] : []);
    }
  });

  it("knows no workspace without a launch record or a registered repository", async () => {
    for (const state of [{ launch: null }, { launch: { ...launch, projectId: "prj_gone" } }]) {
      const { port } = effects(state);
      await expect(retireHostedWorkspace("wsp_a", port)).rejects.toMatchObject({
        code: "workspace_not_found",
      });
    }
  });
});

describe("closing a finished conversation (ADR-0700)", () => {
  const close = (port: WorkspaceRetireEffects) =>
    retireHostedWorkspace("wsp_a", port, { finished: true, leaveWaitMs: 20 });
  const steps = (changes: readonly string[]) =>
    changes.filter((change) => /^(?:recorded|forgot|worktree|retired)/u.test(change));

  it("looks at every worktree first, again right before each goes, and records it before", async () => {
    const { port, changes, reports, checks } = effects({
      finished: true,
      merged: false,
      members: { wsp_a: ["wsp_member"] },
    });
    expect(await close(port)).toMatchObject({ worktree: "removed" });
    expect(steps(changes)).toEqual([
      "recorded /repo-wt/fix",
      "worktree /repo-wt/fix",
      "retired wsp_member",
      "recorded /repo-wt/fix",
      "worktree /repo-wt/fix",
      "retired wsp_a",
    ]);
    expect(checks).toHaveLength(4);
    expect(reports).toEqual(["not open", "handed on wsp_a"]);
  });

  it("closes and leaves the worktree when something in it may be the only copy", async () => {
    const { port, changes, reports } = effects({ finished: true, states: [leave, leave] });
    expect(await close(port)).toMatchObject({ worktree: "kept", branch: "kept" });
    // Nothing of it goes, neither the worktree, its branch, nor its records; only its claims end.
    expect(changes).toEqual(["released wsp_a", "settings session-a,session-b", "retired wsp_a"]);
    expect(reports).toEqual(["left ignored_files", "not open", "handed on wsp_a"]);
  });

  it.each(["hidden_changes", "not_checked"] as const)(
    "keeps the claims of a worktree left for %s, which may hold an uncommitted change",
    async (reason) => {
      const left: WorktreeState = { kind: "leave", reason };
      const { port, changes } = effects({ finished: true, states: [left, left] });
      expect(await close(port)).toMatchObject({ worktree: "kept" });
      expect(changes).not.toContain("released wsp_a");
    },
  );

  it("stays open when its claims cannot be ended", async () => {
    const { port, changes, reports } = effects({
      finished: true,
      states: [leave, leave],
      releaseFails: true,
    });
    await expect(close(port)).rejects.toThrow("the store does not write");
    expect(changes).toEqual([]);
    expect(reports).toEqual(["open not_removed"]);
  });

  it("leaves only the worktree that holds it", async () => {
    const { port, changes, reports } = effects({
      finished: true,
      members: { wsp_a: ["wsp_member"] },
      states: [leave, REMOVE, leave, REMOVE],
    });
    await close(port);
    expect(steps(changes)).toEqual([
      "retired wsp_member",
      "recorded /repo-wt/fix",
      "worktree /repo-wt/fix",
      "retired wsp_a",
    ]);
    expect(reports).toEqual(["left ignored_files", "not open", "handed on wsp_a"]);
  });

  it("leaves one Git does not remove, and takes its record back", async () => {
    const { port, changes, reports } = effects({ finished: true, removeFails: true });
    expect(await close(port)).toMatchObject({ worktree: "kept" });
    expect(steps(changes)).toEqual([
      "recorded /repo-wt/fix",
      "forgot /repo-wt/fix",
      "retired wsp_a",
    ]);
    expect(reports).toEqual(["left not_removed", "not open", "handed on wsp_a"]);
  });

  it("carries Lervo's own files out of a worktree as it records it, before it goes", async () => {
    const carry = [".lervo/data", ".lervo/state"];
    const { port, changes } = effects({ finished: true, states: [REMOVE, { ...REMOVE, carry }] });
    expect(await close(port)).toMatchObject({ worktree: "removed" });
    expect(steps(changes).slice(0, 2)).toEqual([
      "recorded /repo-wt/fix carrying .lervo/data,.lervo/state",
      "worktree /repo-wt/fix",
    ]);
  });

  it("leaves one whose Lervo files do not move, with everything back in place", async () => {
    const { port, changes, reports } = effects({ finished: true, carryFails: true });
    expect(await close(port)).toMatchObject({ worktree: "kept" });
    expect(steps(changes)).toEqual(["retired wsp_a"]);
    expect(reports).toEqual(["left not_removed", "not open", "handed on wsp_a"]);
  });

  it("removes nothing when what was said on its work cannot be kept (ADR-0879)", async () => {
    const { port, changes, reports } = effects({ finished: true, wordsFail: true });
    await expect(close(port)).rejects.toMatchObject({ code: "conversation_not_recorded" });
    expect(changes).toEqual([]);
    expect(reports).toEqual(["open not_removed"]);
  });

  it("changes nothing while work is open", async () => {
    const { port, changes, reports, checks } = effects({ finished: false });
    await expect(close(port)).rejects.toMatchObject({ code: "conversation_not_finished" });
    expect([changes, reports, checks]).toEqual([[], ["not open"], []]);
  });

  it("removes nothing when work came in after the first look", async () => {
    const { port, changes, reports } = effects({ finished: [true, false] });
    await expect(close(port)).rejects.toMatchObject({ code: "conversation_not_finished" });
    expect(changes).toEqual([]);
    expect(reports).toEqual(["not open"]);
  });

  it.each([
    [
      "a change in any worktree",
      { states: [REMOVE, open("uncommitted_changes")] },
      "uncommitted_changes",
    ],
    ["a worktree that cannot be read", { states: [open("not_checked")] }, "not_checked"],
    ["new files", { changes: true }, "uncommitted_changes"],
    ["a program that runs in it", { inUse: true }, "in_use"],
    ["a change that waits for integration", { pending: true }, "waits_for_integration"],
  ])(
    "stays open, with nothing removed and the reason listed, for %s",
    async (_what, state, reason) => {
      const { port, changes, reports } = effects({
        finished: true,
        members: { wsp_a: ["wsp_member"] },
        ...state,
      });
      await expect(close(port)).rejects.toBeDefined();
      expect(changes).toEqual([]);
      expect(reports).toEqual([`open ${reason}`]);
    },
  );

  it("keeps on record what went before a later worktree stopped the close", async () => {
    const { port, changes, reports } = effects({
      finished: true,
      states: [REMOVE, REMOVE, REMOVE, open("uncommitted_changes")],
      members: { wsp_a: ["wsp_member"] },
    });
    await expect(close(port)).rejects.toMatchObject({ code: "conversation_kept" });
    expect(steps(changes)).toEqual([
      "recorded /repo-wt/fix",
      "worktree /repo-wt/fix",
      "retired wsp_member",
    ]);
    expect(reports).toEqual(["open uncommitted_changes"]);
  });

  it("hands the work on when the owner removes a conversation, and says so when it cannot", async () => {
    const { port, reports, checks } = effects({});
    await retireHostedWorkspace("wsp_a", port);
    expect(reports).toEqual(["handed on wsp_a"]);
    expect(checks).toEqual(["/repo-wt/fix"]);
    const failing = effects({ leaveFails: true });
    await expect(retireHostedWorkspace("wsp_a", failing.port)).rejects.toMatchObject({
      code: "work_not_handed_on",
    });
    expect(failing.changes).toContain("retired wsp_a");
  });
});

describe("closing one place its agent left (ADR-0869)", () => {
  const unused = {
    place: {
      workspaceId: "wsp_old",
      projectId: "prj_1",
      branch: "lervo/machining-fix-abc123",
      room: "wsp_a",
    },
    worktree: "/repo-wt/old",
  };
  const still = async () => undefined;

  it("records and removes that worktree alone, whatever the records say of others", async () => {
    // No launch record names it, and the lookup by branch finds another worktree.
    const { port, changes, reports } = effects({
      launch: null,
      worktree: "/repo-wt/another",
      members: { wsp_old: ["wsp_member"] },
      states: [REMOVE, { kind: "remove", carry: ["notes.log"], commits: [] }],
    });
    await expect(closeUnusedPlace(unused, port, still)).resolves.toMatchObject({
      worktree: "removed",
    });
    expect(changes).toEqual([
      "recorded /repo-wt/old carrying notes.log",
      "worktree /repo-wt/old",
      "conversation wsp_old",
      "branch lervo/machining-fix-abc123",
      "settings session-a,session-b",
      "retired wsp_old",
    ]);
    // Its conversation goes on, so none of its work is handed on.
    expect(reports).toEqual([]);
  });

  it.each([
    [{ inUse: true }, "left in_use by its agent"],
    [{ pending: true }, "left waits_for_integration by its agent"],
    [{ states: [open("uncommitted_changes")] }, "left uncommitted_changes by its agent"],
  ])("leaves and lists one that %j keeps", async (state, report) => {
    const { port, changes, reports } = effects(state);
    await expect(closeUnusedPlace(unused, port, still, { leaveWaitMs: 0 })).rejects.toThrow();
    expect(changes).toEqual([]);
    expect(reports).toEqual([report]);
  });

  it("closes one whose branch is checked out elsewhere, and keeps the branch", async () => {
    const { port, changes } = effects({ checkedOut: true });
    await expect(closeUnusedPlace(unused, port, still)).resolves.toMatchObject({
      worktree: "removed",
      branch: "kept",
    });
    expect(changes).toContain("retired wsp_old");
    expect(changes).not.toContain("branch lervo/machining-fix-abc123");
  });

  it("lists one that the last look leaves as left by its agent", async () => {
    const { port, reports } = effects({ states: [REMOVE, leave] });
    await expect(closeUnusedPlace(unused, port, still)).resolves.toMatchObject({
      worktree: "kept",
    });
    expect(reports).toEqual(["left ignored_files by its agent"]);
  });

  it("asks again right before the worktree goes, and lists nothing when it is used again", async () => {
    const { port, changes, reports } = effects({});
    let asked = 0;
    const used = async () => {
      asked += 1;
      if (asked === 2) throw Object.assign(new Error("in use again"), { code: "place_in_use" });
    };
    await expect(closeUnusedPlace(unused, port, used)).rejects.toMatchObject({
      code: "place_in_use",
    });
    expect(changes).toEqual([]);
    expect(reports).toEqual([]);
  });
});

describe("an owner's removal of a conversation with members (ADR-0884)", () => {
  const withMember = {
    members: { [launch.workspaceId]: ["wsp_member"] },
    memberWorktree: "/repo-wt/member",
  };

  it.each([
    ["holds the only copy of something", { states: [REMOVE, leave] }, "workspace_holds_only_copy"],
    [
      "stands where Lervo did not make it",
      { worktree: null, conversationWorktree: "/own/fix" },
      "workspace_worktree_unresolved",
    ],
  ])("removes no member when the conversation's own folder %s", async (_what, state, code) => {
    const { port, changes } = effects({ ...withMember, ...state });
    await expect(retireHostedWorkspace("wsp_a", port)).rejects.toMatchObject({ code });
    expect(changes).toEqual([]);
  });

  it("looks at each worktree first, and again right before it goes", async () => {
    const { port, checks } = effects(withMember);
    await retireHostedWorkspace("wsp_a", port);
    const each = ["/repo-wt/member", "/repo-wt/fix"];
    expect(checks).toEqual([...each, ...each]);
  });

  it("says what went when something stops it after a member's folder is gone", async () => {
    const { port } = effects({ ...withMember, states: [REMOVE, REMOVE, REMOVE, leave] });
    const error: unknown = await retireHostedWorkspace("wsp_a", port).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "workspace_partly_removed",
      details: {
        workspaceId: "wsp_a",
        reason: "workspace_holds_only_copy",
        removed: ["/repo-wt/member"],
        path: "/repo-wt/fix",
      },
    });
    expect((error as Error).message).toContain("removed /repo-wt/member");
  });

  it("keeps the plain failure when no folder had gone", async () => {
    const { port } = effects({ ...withMember, removeFails: "/repo-wt/member" });
    await expect(retireHostedWorkspace("wsp_a", port)).rejects.toThrow("git refused");
  });

  it("names every folder it left because Lervo did not make it there", async () => {
    const { port } = effects({
      ...withMember,
      elsewhere: {
        [launch.branch]: ["/old/fix"],
        "lervo/machining-fix-abc123": ["/old/member"],
      },
    });
    expect((await retireHostedWorkspace("wsp_a", port)).leftWorktrees).toEqual([
      { workspaceId: "wsp_member", path: "/old/member" },
      { workspaceId: "wsp_a", path: "/old/fix" },
    ]);
    const { port: none } = effects({});
    expect(await retireHostedWorkspace("wsp_a", none)).not.toHaveProperty("leftWorktrees");
  });

  it("removes nothing when it cannot read which folders it would leave", async () => {
    const { port, changes } = effects(withMember);
    const unreadable = Object.assign(new Error("unreadable"), { code: "worktrees_unreadable" });
    const failing = {
      ...port,
      worktreesElsewhere: async (_root: string, branch: string) => {
        if (branch === launch.branch) throw unreadable;
        return [];
      },
    };
    await expect(retireHostedWorkspace("wsp_a", failing)).rejects.toBe(unreadable);
    expect(changes).toEqual([]);
  });

  describe("names the folders it left when asked again", () => {
    const elsewhere = {
      [launch.branch]: ["/old/fix"],
      "lervo/machining-fix-abc123": ["/old/member"],
    };
    const left = {
      workspaceId: "wsp_a",
      leftWorktrees: [
        { workspaceId: "wsp_member", path: "/old/member" },
        { workspaceId: "wsp_a", path: "/old/fix" },
      ],
    };

    it("after the work could not be handed on", async () => {
      const { port } = effects({ ...withMember, elsewhere, leaveFails: true });
      await expect(retireHostedWorkspace("wsp_a", port)).rejects.toMatchObject({
        code: "work_not_handed_on",
      });
      expect(await readLeftWorktrees("wsp_a", port)).toEqual(left);
    });

    it("after a removal that stopped part way", async () => {
      const { port, changes } = effects({
        ...withMember,
        elsewhere,
        states: [REMOVE, REMOVE, REMOVE, leave],
      });
      await expect(retireHostedWorkspace("wsp_a", port)).rejects.toMatchObject({
        code: "workspace_partly_removed",
      });
      const before = [...changes];
      expect(await readLeftWorktrees("wsp_a", port)).toEqual(left);
      expect(changes).toEqual(before);
    });

    it("after a removal whose answer was lost", async () => {
      const { port } = effects({ ...withMember, elsewhere });
      const answer = await retireHostedWorkspace("wsp_a", port);
      expect(await readLeftWorktrees("wsp_a", port)).toEqual({
        workspaceId: "wsp_a",
        leftWorktrees: answer.leftWorktrees,
      });
    });

    it("and fails, naming those it found, when a member's record is gone", async () => {
      const { port } = effects({ ...withMember, elsewhere, membersForgotten: true });
      await expect(readLeftWorktrees("wsp_a", port)).rejects.toMatchObject({
        code: "workspace_members_unknown",
        details: left,
      });
    });

    it("and says that there is none, or that the workspace is unknown", async () => {
      const { port } = effects({});
      expect(await readLeftWorktrees("wsp_a", port)).toEqual({
        workspaceId: "wsp_a",
        leftWorktrees: [],
      });
      const unknown = { ...port, latestLaunch: async () => null };
      await expect(readLeftWorktrees("wsp_a", unknown)).rejects.toMatchObject({
        code: "workspace_not_found",
      });
    });
  });
});
