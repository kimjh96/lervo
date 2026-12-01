import { describe, expect, it } from "vitest";

import { OUTSIDE_RECHECK_MS } from "../src/conversation-sweep-rules.js";
import {
  pullRequestsOf,
  type SweepCandidate,
  type SweepEffects,
  sweepFinishedConversations,
} from "../src/conversation-sweep.js";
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

/** Fake effects: each conversation's branch and worktree facts, and a log of what happened. */
function effects(
  candidates: SweepCandidate[],
  options: {
    pullRequests?: Record<string, string[]> | null;
    worktree?: Record<string, Partial<WorktreeFacts["worktree"]>>;
    refuse?: string[];
    running?: string[];
  } = {},
) {
  const log: string[] = [];
  const fake: SweepEffects = {
    candidates: async () => candidates,
    pullRequests: async () =>
      options.pullRequests === null ? null : new Map(Object.entries(options.pullRequests ?? {})),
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
    keepWorkstream: async () => ({ artifactId: "art_1", contentHash: "sha256:1" }),
    markRetiring: async (conversation, _mark, _since, free) => {
      log.push(`retiring:${conversation.workspaceId}`);
      return !(options.refuse ?? []).includes(conversation.workspaceId) && (await free());
    },
    remove: async (conversation) => {
      log.push(`remove:${conversation.workspaceId}`);
      return { branchDeleted: true };
    },
    markRetired: async (conversation) => {
      log.push(`retired:${conversation.workspaceId}`);
    },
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
        workstream: { artifactId: "art_1", contentHash: "sha256:1" },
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
    expect(log).toEqual([]);
    expect(outcome.kept).toEqual([
      {
        workspaceId: "wsp_dirty",
        projectId: "prj_1",
        title: "dirty",
        path: "/wt/dirty",
        reason: "uncommitted_changes",
        bytes: 1000,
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
      "retiring:wsp_two",
      "remove:wsp_two",
      "retired:wsp_two",
    ]);
    expect(outcome.removed.map((removed) => removed.workspaceId)).toEqual(["wsp_two"]);
    expect(outcome.stoppedBy).toBe("limit");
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
    const { fake } = effects([gone], { pullRequests: null });
    const outcome = await sweepFinishedConversations(fake, options());
    expect(outcome.judgedBy).toBe("main_only");
    expect(outcome.removed).toEqual([]);
    expect(outcome.nextCheckAt).toBeNull();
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
    expect(log).toEqual(["retiring:wsp_done"]);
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
});

describe("a sweep that dies", () => {
  const steps = ["remove", "reported", "retired"] as const;
  for (const step of steps)
    it(`leaves a removal that is reported or left retiring when it dies at ${step}`, async () => {
      const done = candidate("done");
      const { fake, log } = effects([done], { pullRequests: { [done.branch]: ["MERGED"] } });
      const die = (at: string) => {
        if (at === step) throw new Error(`died at ${at}`);
      };
      const remove = fake.remove;
      const markRetired = fake.markRetired;
      fake.remove = async (conversation) => {
        die("remove");
        return remove(conversation);
      };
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
      // Never `retired` without a report: what dies before the report stays `retiring`, which
      // the next sweep settles and reports.
      const retired = log.includes("retired:wsp_done");
      expect(retired && !log.includes("reported:wsp_done")).toBe(false);
      expect(log[0]).toBe("retiring:wsp_done");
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
