import { describe, expect, it } from "vitest";

import { OUTSIDE_RECHECK_MS } from "../src/conversation-sweep-rules.js";
import { pullRequestsOf, sweepFinishedConversations } from "../src/conversation-sweep.js";
import type {
  StaleMark,
  SweepCandidate,
  SweepEffects,
  WorktreeState,
} from "../src/conversation-sweep-effects.js";
import type { WorktreeFacts } from "../src/conversation-sweep-worktree.js";

const now = new Date("2026-12-02T12:00:00Z");
const longAgo = "2026-11-30T00:00:00Z";

const clean: WorktreeFacts["worktree"] = {
  uncommitted: false,
  unpushed: false,
  reflogOnly: false,
  operationInProgress: false,
  worktreeRefs: false,
  unrebuildableIgnored: 0,
};

const candidate = (name: string): SweepCandidate => ({
  workspaceId: `wsp_${name}`,
  projectId: "prj_1",
  title: name,
  repositoryRoot: "/repo",
  branch: `lervo/${name}-abcdef`,
  worktree: `/wt/${name}`,
  ownerTopLevel: false,
  doneAt: null,
});

const copy = { path: "/copies/wsp.json", contentHash: "sha256:1" };

/** Fake effects: each conversation's branch and worktree facts, and a log of what happened. */
function effects(
  candidates: SweepCandidate[],
  options: {
    pullRequests?: Record<string, string[]> | "gh_missing" | "gh_failed";
    worktree?: Record<string, Partial<WorktreeFacts["worktree"]>>;
    refuse?: string[];
    running?: string[];
    failRemoval?: Record<string, WorktreeState>;
    stale?: StaleMark[];
    states?: Record<string, WorktreeState>;
  } = {},
) {
  const log: string[] = [];
  const states = { ...options.states };
  const fake: SweepEffects = {
    candidates: async () => candidates,
    pullRequests: async () =>
      typeof options.pullRequests === "string"
        ? { failure: options.pullRequests }
        : { states: new Map(Object.entries(options.pullRequests ?? {})) },
    activity: async (conversation) => ({
      lastTurnEndedAt: longAgo,
      sessionRunning: (options.running ?? []).includes(conversation.workspaceId),
      routed: false,
      answerOwedSince: null,
    }),
    worktreeFacts: async (conversation) => ({
      head: "a".repeat(40),
      branches: [conversation.branch],
      allInDefaultBranch: false,
      worktree: { ...clean, ...options.worktree?.[conversation.workspaceId] },
    }),
    locked: async () => false,
    bytes: async () => 1000,
    keptBytes: async (conversation) => {
      log.push(`keptBytes:${conversation.workspaceId}`);
      return 500;
    },
    keepWorkstream: async () => copy,
    dropWorkstreamCopy: async (dropped) => {
      log.push(`drop:${dropped.path}`);
    },
    markRetiring: async (conversation, _mark, _since, free) => {
      log.push(`retiring:${conversation.workspaceId}`);
      return !(options.refuse ?? []).includes(conversation.workspaceId) && (await free());
    },
    remove: async (conversation) => {
      log.push(`remove:${conversation.workspaceId}`);
      const left = options.failRemoval?.[conversation.workspaceId];
      if (left !== undefined) {
        states[conversation.worktree ?? ""] = left;
        throw Object.assign(new Error("in use"), { code: "workspace_in_use" });
      }
      return { branchDeleted: true };
    },
    markRetired: async (conversation) => {
      log.push(`retired:${conversation.workspaceId}`);
    },
    clearRetiring: async (conversation) => {
      log.push(`clear:${conversation.workspaceId}`);
    },
    staleRetiring: async () => options.stale ?? [],
    worktreeState: async (path) => states[path] ?? "whole",
  };
  return { fake, log };
}

const options = (changes: Partial<Parameters<typeof sweepFinishedConversations>[1]> = {}) => ({
  dryRun: false,
  limit: 20,
  deadline: new Date(Date.now() + 60_000),
  now,
  isShown: async () => false,
  ...changes,
});

describe("the conversation sweep", () => {
  it("removes a finished conversation in order, mark first, and reports each removal as it happens", async () => {
    const done = candidate("done");
    const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
    const reported: string[] = [];
    const outcome = await sweepFinishedConversations(
      fake,
      options({
        onRemoved: async (removed) => {
          log.push(`reported:${removed.workspaceId}`);
          reported.push(removed.workspaceId);
        },
      }),
    );
    expect(log).toEqual([
      "retiring:wsp_done",
      "remove:wsp_done",
      "reported:wsp_done",
      "retired:wsp_done",
    ]);
    expect(reported).toEqual(["wsp_done"]);
    expect(outcome.removed).toEqual([
      {
        workspaceId: "wsp_done",
        projectId: "prj_1",
        title: "done",
        repositoryRoot: "/repo",
        path: "/wt/done",
        branch: done.branch,
        head: "a".repeat(40),
        branchDeleted: true,
        bytes: 1000,
        workstreamCopy: copy,
      },
    ]);
    expect(outcome.judgedBy).toBe("pull_requests");
  });

  it("keeps a finished conversation whose work cannot be recovered, and removes nothing of it", async () => {
    const dirty = candidate("dirty");
    const { fake, log } = effects([dirty], {
      pullRequests: { [dirty.branch]: ["CLOSED"] },
      worktree: { wsp_dirty: { uncommitted: true } },
    });
    const outcome = await sweepFinishedConversations(fake, options());
    expect(log).toEqual(["keptBytes:wsp_dirty"]);
    expect(outcome.kept).toEqual([
      {
        workspaceId: "wsp_dirty",
        projectId: "prj_1",
        title: "dirty",
        path: "/wt/dirty",
        reason: "uncommitted_changes",
        bytes: 500,
      },
    ]);
  });

  it("leaves a conversation whose mark a join refused, and stops at the limit", async () => {
    const [one, two, three] = [candidate("one"), candidate("two"), candidate("three")];
    const merged = {
      [one.branch]: ["MERGED"],
      [two.branch]: ["MERGED"],
      [three.branch]: ["MERGED"],
    };
    const { fake, log } = effects([one, two, three], { pullRequests: merged, refuse: ["wsp_one"] });
    const outcome = await sweepFinishedConversations(fake, options({ limit: 1 }));
    expect(log).toEqual([
      "retiring:wsp_one",
      `drop:${copy.path}`,
      "retiring:wsp_two",
      "remove:wsp_two",
      "retired:wsp_two",
    ]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_two"]);
    expect(outcome.stoppedBy).toBe("limit");
    // What the limit put off is looked at again as soon as the next sweep may run.
    expect(outcome.nextCheckAt).toBe(now.toISOString());
  });

  it("changes nothing in a dry run, and looks again within 6 hours while a pull request is open", async () => {
    const [done, open] = [candidate("done"), candidate("open")];
    const { fake, log } = effects([done, open], {
      pullRequests: { [done.branch]: ["MERGED"], [open.branch]: ["OPEN"] },
    });
    const outcome = await sweepFinishedConversations(fake, options({ dryRun: true }));
    expect(log).toEqual([]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_done"]);
    expect(outcome.nextCheckAt).toBe(new Date(now.getTime() + OUTSIDE_RECHECK_MS).toISOString());
    expect(outcome.waitingOnPullRequests).toBe(1);
  });

  it("judges by the default branch alone without gh, and skips a conversation whose worktree is gone", async () => {
    const gone = { ...candidate("gone"), worktree: null };
    const { fake } = effects([gone], { pullRequests: "gh_missing" });
    const outcome = await sweepFinishedConversations(fake, options());
    expect(outcome.judgedBy).toBe("main_only");
    expect(outcome.pullRequestFailure).toBeNull();
    expect(outcome.removed).toEqual([]);
    expect(outcome.nextCheckAt).toBeNull();
  });

  it("says when gh was found but failed", async () => {
    const { fake } = effects([candidate("done")], { pullRequests: "gh_failed" });
    const outcome = await sweepFinishedConversations(fake, options());
    expect(outcome.judgedBy).toBe("main_only");
    expect(outcome.pullRequestFailure).toBe("gh_failed");
  });

  it("starts no removal after the deadline by the clock it was given", async () => {
    const done = candidate("done");
    const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
    const deadline = new Date("2026-12-02T12:05:00Z");
    const outcome = await sweepFinishedConversations(
      fake,
      options({ deadline, clock: () => deadline.getTime() }),
    );
    expect(log).toEqual([]);
    expect(outcome.stoppedBy).toBe("deadline");
  });
});

describe("a conversation the owner reads", () => {
  it("is never removed while the ADE shows it", async () => {
    const done = candidate("done");
    const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
    const outcome = await sweepFinishedConversations(fake, options({ isShown: async () => true }));
    expect(log).toEqual([]);
    expect(outcome.removed).toEqual([]);
  });

  it("is left when the owner opens it between its judgment and its removal", async () => {
    const done = candidate("done");
    const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
    let asked = 0;
    // Not shown when judged; shown when asked again under the lock.
    const isShown = async () => ++asked > 1;
    const outcome = await sweepFinishedConversations(fake, options({ isShown }));
    // The workstream copy made for the removal goes with it.
    expect(log).toEqual(["retiring:wsp_done", `drop:${copy.path}`]);
    expect(outcome.removed).toEqual([]);
  });
});

describe("a conversation a resting session holds", () => {
  it("is listed stoppable for the ADE and not removed", async () => {
    const [held, done] = [candidate("held"), candidate("done")];
    const { fake } = effects([held, done], {
      pullRequests: { [held.branch]: ["MERGED"], [done.branch]: ["MERGED"] },
      running: ["wsp_held"],
    });
    const outcome = await sweepFinishedConversations(fake, options());
    expect(outcome.stoppable).toEqual(["wsp_held"]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_done"]);
  });

  it("is listed at most `limit` times, and never on a dry run", async () => {
    const held = [candidate("one"), candidate("two")];
    const merged = Object.fromEntries(
      held.map((conversation) => [conversation.branch, ["MERGED"]]),
    );
    const running = held.map((conversation) => conversation.workspaceId);
    const { fake } = effects(held, { pullRequests: merged, running });
    expect((await sweepFinishedConversations(fake, options({ limit: 1 }))).stoppable).toEqual([
      "wsp_one",
    ]);
    expect((await sweepFinishedConversations(fake, options({ dryRun: true }))).stoppable).toEqual(
      [],
    );
  });
});

describe("a worktree Git cannot read", () => {
  it("is listed and left, and the sweep goes on with the next conversation", async () => {
    const [broken, done] = [candidate("broken"), candidate("done")];
    const { fake } = effects([broken, done], {
      pullRequests: { [broken.branch]: ["MERGED"], [done.branch]: ["MERGED"] },
    });
    const facts = fake.worktreeFacts;
    fake.worktreeFacts = async (conversation, path) => {
      if (conversation.workspaceId === "wsp_broken") throw new Error("not a git repository");
      return facts(conversation, path);
    };
    const outcome = await sweepFinishedConversations(fake, options());
    expect(outcome.failed).toEqual([
      { workspaceId: "wsp_broken", path: "/wt/broken", code: "worktree_unreadable" },
    ]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_done"]);
  });
});

describe("a removal that fails", () => {
  it("is reported, and the sweep goes on with the next conversation", async () => {
    const [busy, done] = [candidate("busy"), candidate("done")];
    const { fake, log } = effects([busy, done], {
      pullRequests: { [busy.branch]: ["MERGED"], [done.branch]: ["MERGED"] },
      failRemoval: { wsp_busy: "whole" },
    });
    const outcome = await sweepFinishedConversations(fake, options());
    // The worktree is whole: its mark and its workstream copy go, so the next sweep judges it again.
    expect(log).toEqual([
      "retiring:wsp_busy",
      "remove:wsp_busy",
      "clear:wsp_busy",
      `drop:${copy.path}`,
      "retiring:wsp_done",
      "remove:wsp_done",
      "retired:wsp_done",
    ]);
    expect(outcome.failed).toEqual([
      { workspaceId: "wsp_busy", path: "/wt/busy", code: "workspace_in_use" },
    ]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_done"]);
    expect(outcome.nextCheckAt).toBe(now.toISOString());
  });

  it("keeps its mark when the worktree is half gone, so only the mark can bring it back", async () => {
    const half = candidate("half");
    const { fake, log } = effects([half], {
      pullRequests: { [half.branch]: ["MERGED"] },
      failRemoval: { wsp_half: "partial" },
    });
    await sweepFinishedConversations(fake, options());
    expect(log).toEqual(["retiring:wsp_half", "remove:wsp_half"]);
  });
});

describe("a mark a dead sweep left", () => {
  const mark = (name: string) => ({
    candidate: candidate(name),
    mark: {
      path: `/wt/${name}`,
      branch: `lervo/${name}-abcdef`,
      head: "b".repeat(40),
      workstreamCopy: copy,
    },
  });

  it("is cleared over a whole worktree, and finished, reported, and retired over a gone or partial one", async () => {
    const { fake, log } = effects([], {
      stale: [mark("whole"), mark("gone"), mark("partial")],
      states: { "/wt/gone": "gone", "/wt/partial": "partial" },
    });
    const reported: string[] = [];
    const outcome = await sweepFinishedConversations(
      fake,
      options({ onRemoved: async (removed) => void reported.push(removed.workspaceId) }),
    );
    expect(log).toEqual([
      "clear:wsp_whole",
      `drop:${copy.path}`,
      "remove:wsp_gone",
      "retired:wsp_gone",
      "remove:wsp_partial",
      "retired:wsp_partial",
    ]);
    expect(reported).toEqual(["wsp_gone", "wsp_partial"]);
    expect(outcome.removed[0]).toMatchObject({
      workspaceId: "wsp_gone",
      head: "b".repeat(40),
      bytes: 0,
      workstreamCopy: copy,
    });
  });

  it("is left alone by a dry run", async () => {
    const { fake, log } = effects([], { stale: [mark("gone")], states: { "/wt/gone": "gone" } });
    await sweepFinishedConversations(fake, options({ dryRun: true }));
    expect(log).toEqual([]);
  });
});

describe("a sweep that dies", () => {
  const steps = ["reported", "retired"] as const;
  for (const step of steps)
    it(`never leaves a removal retired without its report when it dies at ${step}`, async () => {
      const done = candidate("done");
      const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
      const die = (at: string) => {
        if (at === step) throw new Error(`died at ${at}`);
      };
      const markRetired = fake.markRetired;
      fake.markRetired = async (conversation) => {
        die("retired");
        return markRetired(conversation);
      };
      const run = sweepFinishedConversations(
        fake,
        options({
          onRemoved: async (removed) => {
            die("reported");
            log.push(`reported:${removed.workspaceId}`);
          },
        }),
      );
      await expect(run).rejects.toThrow(`died at ${step}`);
      // What dies before the report stays `retiring`, which the next sweep settles and reports.
      const retired = log.includes("retired:wsp_done");
      expect(retired && !log.includes("reported:wsp_done")).toBe(false);
      expect(log.slice(0, 2)).toEqual(["retiring:wsp_done", "remove:wsp_done"]);
    });
});

describe("a conversation's pull requests", () => {
  it("counts every branch, open before done", () => {
    const states = new Map([
      ["a", ["MERGED"]],
      ["b", ["OPEN", "CLOSED"]],
    ]);
    expect(pullRequestsOf(states, ["a"])).toBe("done");
    expect(pullRequestsOf(states, ["a", "b"])).toBe("open");
    expect(pullRequestsOf(states, ["c"])).toBe("none");
    expect(pullRequestsOf(null, ["a"])).toBe("unknown");
  });
});
