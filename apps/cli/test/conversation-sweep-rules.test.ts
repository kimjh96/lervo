import { describe, expect, it } from "vitest";

import {
  type ConversationFacts,
  judgeConversation,
  nextCheckAt,
  OUTSIDE_RECHECK_MS,
  rebuildableIgnoredPath,
} from "../src/conversation-sweep-rules.js";

const now = Date.parse("2026-12-02T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();

const finished: ConversationFacts = {
  ownerTopLevel: false,
  doneAt: null,
  lastTurnEndedAt: hoursAgo(2),
  pullRequests: "done",
  allInDefaultBranch: false,
  sessionRunning: false,
  shown: false,
  routed: false,
  answerOwedSince: null,
  locked: false,
  worktree: {
    uncommitted: false,
    unpushed: false,
    reflogOnly: false,
    operationInProgress: false,
    worktreeRefs: false,
    unrebuildableIgnored: 0,
  },
};
const judge = (changes: Partial<ConversationFacts>) =>
  judgeConversation({ ...finished, ...changes }, now);
const judgeWorktree = (changes: Partial<ConversationFacts["worktree"]>) =>
  judge({ worktree: { ...finished.worktree, ...changes } });

describe("whether a conversation is finished", () => {
  it("removes an agent's conversation whose pull requests are done an hour after its last turn", () => {
    expect(judge({})).toEqual({ kind: "remove" });
    expect(judge({ lastTurnEndedAt: hoursAgo(0.5) })).toMatchObject({ kind: "wait" });
    expect(judge({ lastTurnEndedAt: null })).toEqual({ kind: "remove" });
  });

  it("waits while a pull request is open, from any branch of the conversation", () => {
    expect(judge({ pullRequests: "open" })).toMatchObject({ kind: "wait" });
  });

  it("removes a conversation without pull requests only when the default branch holds everything after 24 hours", () => {
    expect(judge({ pullRequests: "none", allInDefaultBranch: false })).toMatchObject({
      kind: "wait",
    });
    expect(judge({ pullRequests: "none", allInDefaultBranch: true })).toMatchObject({
      kind: "wait",
    });
    expect(
      judge({ pullRequests: "none", allInDefaultBranch: true, lastTurnEndedAt: hoursAgo(25) }),
    ).toEqual({ kind: "remove" });
    // Without `gh` the same rule judges every conversation (`main_only`).
    expect(
      judge({ pullRequests: "unknown", allInDefaultBranch: true, lastTurnEndedAt: hoursAgo(25) }),
    ).toEqual({ kind: "remove" });
    expect(judge({ pullRequests: "unknown", lastTurnEndedAt: hoursAgo(25) })).toMatchObject({
      kind: "wait",
    });
  });

  it("waits 7 days for the owner's own top-level conversation, and no hour after a declared done", () => {
    expect(judge({ ownerTopLevel: true, lastTurnEndedAt: hoursAgo(24 * 6) })).toMatchObject({
      kind: "wait",
    });
    expect(judge({ ownerTopLevel: true, lastTurnEndedAt: hoursAgo(24 * 7) })).toEqual({
      kind: "remove",
    });
    expect(judge({ doneAt: hoursAgo(0.1), lastTurnEndedAt: hoursAgo(0.1) })).toEqual({
      kind: "remove",
    });
  });

  it("waits while a session runs, the ADE shows it, or the room routes a turn, and never sweeps a locked worktree", () => {
    // Only a running session holds it: the ADE may stop that session.
    expect(judge({ sessionRunning: true })).toEqual({ kind: "wait", stoppable: true });
    expect(judge({ sessionRunning: true, pullRequests: "open" })).toEqual({
      kind: "wait",
      outside: true,
    });
    expect(
      judge({ sessionRunning: true, worktree: { ...finished.worktree, uncommitted: true } }),
    ).toEqual({ kind: "wait" });
    expect(judge({ shown: true })).toMatchObject({ kind: "wait" });
    expect(judge({ routed: true })).toMatchObject({ kind: "wait" });
    expect(judge({ locked: true, worktree: { ...finished.worktree, uncommitted: true } })).toEqual({
      kind: "skip",
    });
  });

  it("lists an answer owed for 7 days instead of waiting for it forever", () => {
    expect(judge({ answerOwedSince: hoursAgo(24) })).toMatchObject({ kind: "wait" });
    expect(judge({ answerOwedSince: hoursAgo(24 * 7) })).toEqual({
      kind: "keep",
      reason: "answer_owed",
    });
  });
});

describe("whether a finished conversation's work is recoverable", () => {
  it("keeps it with the first check that fails", () => {
    expect(judgeWorktree({ uncommitted: true, unpushed: true })).toEqual({
      kind: "keep",
      reason: "uncommitted_changes",
    });
    expect(judgeWorktree({ unpushed: true })).toEqual({ kind: "keep", reason: "unpushed_commits" });
    expect(judgeWorktree({ reflogOnly: true })).toEqual({
      kind: "keep",
      reason: "reflog_only_commits",
    });
    expect(judgeWorktree({ operationInProgress: true })).toEqual({
      kind: "keep",
      reason: "operation_in_progress",
    });
    expect(judgeWorktree({ worktreeRefs: true })).toEqual({
      kind: "keep",
      reason: "worktree_refs",
    });
    expect(judgeWorktree({ unrebuildableIgnored: 1 })).toEqual({
      kind: "keep",
      reason: "ignored_files",
    });
  });

  it("never keeps an unfinished conversation for what its worktree holds", () => {
    expect(
      judge({ pullRequests: "open", worktree: { ...finished.worktree, uncommitted: true } }),
    ).toMatchObject({ kind: "wait" });
  });
});

describe("which ignored files can be rebuilt", () => {
  it("judges each file by the directories in its own path", () => {
    for (const path of [
      "node_modules/react/index.js",
      "apps/ade/node_modules/.vite/deps/a.js",
      "apps/ade/target/debug/lervo-session-host",
      "packages/core/dist/index.js",
      "apps/ade/src-tauri/gen/schemas/desktop-schema.json",
      "apps/ade/src-tauri/binaries/lervo-session-host-aarch64-apple-darwin",
      "packages/core/tsconfig.tsbuildinfo",
      ".lervo/data/repository-source-gate.sqlite",
      ".lervo/state/workstreams/current.json",
      ".lervo/run/resident.pid",
    ])
      expect(rebuildableIgnoredPath(path, false), path).toBe(true);
    for (const path of [
      ".env",
      "apps/ade/capture-709/frame.png",
      "notes/dist",
      "src-tauri/gen",
      ".lervo/other/file",
    ])
      expect(rebuildableIgnoredPath(path, false), path).toBe(false);
  });

  it("takes Claude Code's local settings only when they are the core's own bytes", () => {
    expect(rebuildableIgnoredPath(".claude/settings.local.json", true)).toBe(true);
    expect(rebuildableIgnoredPath(".claude/settings.local.json", false)).toBe(false);
  });
});

describe("when a sweep looks again", () => {
  const at = (hours: number) => now + hours * 60 * 60 * 1000;

  it("names when time alone may finish a waiting conversation", () => {
    expect(judge({ lastTurnEndedAt: hoursAgo(0.5) })).toEqual({ kind: "wait", until: at(0.5) });
    expect(judge({ answerOwedSince: hoursAgo(24) })).toEqual({ kind: "wait", until: at(24 * 6) });
    expect(
      judge({ pullRequests: "none", allInDefaultBranch: true, lastTurnEndedAt: hoursAgo(20) }),
    ).toEqual({ kind: "wait", until: at(4) });
    // Someone uses it: no time finishes it.
    expect(judge({ shown: true })).toEqual({ kind: "wait" });
  });

  it("says when a conversation waits on a pull request or the default branch", () => {
    expect(judge({ pullRequests: "open" })).toEqual({ kind: "wait", outside: true });
    expect(judge({ pullRequests: "none", lastTurnEndedAt: hoursAgo(25) })).toEqual({
      kind: "wait",
      outside: true,
    });
  });

  it("looks again at the earliest deadline, and within 6 hours of its start while any waits outside", () => {
    expect(nextCheckAt([{ kind: "remove" }, { kind: "wait" }], now)).toBeNull();
    // Every waiting conversation waits on outside state, and none has a time of its own.
    expect(
      nextCheckAt(
        [
          { kind: "wait", outside: true },
          { kind: "wait", outside: true },
        ],
        now,
      ),
    ).toBe(now + OUTSIDE_RECHECK_MS);
    expect(
      nextCheckAt(
        [
          { kind: "wait", until: at(30) },
          { kind: "wait", until: at(2) },
        ],
        now,
      ),
    ).toBe(at(2));
    expect(
      nextCheckAt(
        [
          { kind: "wait", until: at(30) },
          { kind: "wait", outside: true },
        ],
        now,
      ),
    ).toBe(now + OUTSIDE_RECHECK_MS);
    expect(
      nextCheckAt(
        [
          { kind: "wait", until: at(1) },
          { kind: "wait", outside: true },
        ],
        now,
      ),
    ).toBe(at(1));
  });
});
