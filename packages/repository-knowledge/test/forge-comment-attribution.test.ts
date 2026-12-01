import { describe, expect, it } from "vitest";

import { attributedComments, type ForgeComment, type ObservedForgeEvent } from "../src/index.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const pullRequest = { repository: "kimjh96/lervo", number: 908 };
const other = { repository: "kimjh96/lervo", number: 909 };
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
const now = new Date(Date.UTC(2026, 11, 1, 10, 10, 0));

const hook = (agentId: string | null, seconds: number, number = 908): ObservedForgeEvent => ({
  event: "review_commented",
  target: { kind: "pull_request", repository: "kimjh96/lervo", number },
  agentId,
  occurredAt: at(seconds),
});
const comment = (seconds: number, viewerDidAuthor = true, target = pullRequest): ForgeComment => ({
  pullRequest: target,
  createdAt: at(seconds),
  viewerDidAuthor,
});

describe("forge comment attribution", () => {
  it("uses the hook's records alone when no poll ran", () => {
    expect(attributedComments({ polled: null, observed: [hook(juno, 5)], now })).toEqual([
      { pullRequest, at: at(5), authorAgentId: juno },
    ]);
  });

  it("names the agent whose hook recorded the comment right after the forge made it", () => {
    const attributed = attributedComments({
      polled: [comment(10), comment(20)],
      observed: [hook(orin, 21), hook(juno, 11)],
      now,
    });
    expect(attributed).toEqual([
      { pullRequest, at: at(10), authorAgentId: juno },
      { pullRequest, at: at(20), authorAgentId: orin },
    ]);
  });

  it("passes another account's comment with no agent, and keeps every comment", () => {
    expect(
      attributedComments({ polled: [comment(10, false)], observed: [hook(juno, 11)], now }),
    ).toEqual([
      { pullRequest, at: at(10), authorAgentId: null },
      // The hook's record matched no polled comment of the account, and still counts.
      { pullRequest, at: at(11), authorAgentId: juno },
    ]);
  });

  it("does not match a record on another pull request or outside the window", () => {
    const attributed = attributedComments({
      polled: [comment(10)],
      observed: [hook(juno, 12, 909), hook(orin, 200)],
      now,
    });
    expect(attributed).toContainEqual({ pullRequest, at: at(10), authorAgentId: null });
    expect(attributed).toContainEqual({ pullRequest: other, at: at(12), authorAgentId: juno });
  });

  it("holds a fresh comment of the account until its hook could have recorded it", () => {
    const fresh = new Date(Date.UTC(2026, 11, 1, 10, 0, 30));
    // Polling saw Juno's comment before Juno's hook recorded it: it does not count yet.
    expect(attributedComments({ polled: [comment(10)], observed: [], now: fresh })).toEqual([]);
    expect(
      attributedComments({ polled: [comment(10)], observed: [hook(juno, 31)], now: fresh }),
    ).toEqual([{ pullRequest, at: at(10), authorAgentId: juno }]);
    // Past the window no session recorded it, so no agent wrote it.
    expect(attributedComments({ polled: [comment(10)], observed: [], now })).toEqual([
      { pullRequest, at: at(10), authorAgentId: null },
    ]);
  });
});
