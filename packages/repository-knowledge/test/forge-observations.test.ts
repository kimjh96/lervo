import { describe, expect, it } from "vitest";

import {
  FORGE_OBSERVATION_LIMIT,
  attributedComments,
  hookObservations,
  observedForgeEvents,
  parseForgeObservation,
  retainForgeObservations,
  type ForgeObservation,
} from "../src/index.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const anchor = { kind: "pull_request", repository: "kimjh96/lervo", number: 908 } as const;
const pullRequest = { repository: "kimjh96/lervo", number: 908 };
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
const now = new Date(Date.UTC(2026, 11, 1, 10, 10, 0));

const hook = (agentId: string | null, seconds: number, number = 908): ForgeObservation => ({
  anchor: { ...anchor, number },
  event: "review_commented",
  agentId,
  source: "hook",
  occurredAt: at(seconds),
});
const poll = (
  seconds: number,
  ownAccount = true,
  forgeId = `PRR_${seconds}`,
): ForgeObservation => ({
  anchor,
  event: "review_commented",
  agentId: null,
  source: "poll",
  occurredAt: at(seconds),
  forgeId,
  ownAccount,
});

describe("forge observations", () => {
  it("records a command's events once their pull request or tag is known", () => {
    const events = observedForgeEvents("gh pr review 908 --approve && gh pr merge feature/x", {
      repository: "kimjh96/lervo",
      agentId: juno,
      occurredAt: at(1),
    });
    expect(hookObservations(events)).toEqual([
      { anchor, event: "review_commented", agentId: juno, source: "hook", occurredAt: at(1) },
    ]);
  });

  it("reads back only well-formed records, with no other field", () => {
    const record = poll(3);
    expect(parseForgeObservation(JSON.parse(JSON.stringify({ ...record, body: "x" })))).toEqual(
      record,
    );
    for (const broken of [
      { ...record, source: "transcript" },
      { ...record, agentId: "LERVO_AGENT_ID" },
      { ...record, occurredAt: "yesterday" },
      { ...record, anchor: { kind: "pull_request", repository: "o/r", number: 0 } },
      { ...record, event: "ci_completed" },
      null,
    ])
      expect(parseForgeObservation(broken)).toBeNull();
  });

  it("keeps a polled review once, nothing older than 7 days, and the newest 512", () => {
    const kept = retainForgeObservations([poll(1)], [poll(1), poll(2)], now);
    expect(kept.map((record) => record.forgeId)).toEqual(["PRR_1", "PRR_2"]);
    const old = { ...hook(juno, 0), occurredAt: "2026-11-20T00:00:00.000Z" };
    expect(retainForgeObservations([old], [hook(juno, 5)], now)).toEqual([hook(juno, 5)]);
    const many = Array.from({ length: FORGE_OBSERVATION_LIMIT + 3 }, (_, index) =>
      hook(juno, index % 60),
    );
    expect(retainForgeObservations([], many, now)).toHaveLength(FORGE_OBSERVATION_LIMIT);
  });

  it("uses the hook's records alone when no poll ran", () => {
    expect(attributedComments([hook(juno, 5)], now)).toEqual([
      { pullRequest, at: at(5), authorAgentId: juno, source: "hook" },
    ]);
  });

  it("names the agent whose hook recorded a polled comment right after the forge made it", () => {
    expect(attributedComments([poll(10), poll(20), hook(orin, 21), hook(juno, 11)], now)).toEqual([
      { pullRequest, at: at(10), authorAgentId: juno, source: "hook" },
      { pullRequest, at: at(20), authorAgentId: orin, source: "hook" },
    ]);
  });

  it("passes another account's comment as anyone's, and keeps every hook record", () => {
    expect(attributedComments([poll(10, false), hook(juno, 11)], now)).toEqual([
      { pullRequest, at: at(10), authorAgentId: null, source: "poll" },
      { pullRequest, at: at(11), authorAgentId: juno, source: "hook" },
    ]);
  });

  it("keeps a hook record of a session with no agent as unattributed, not anyone's", () => {
    expect(attributedComments([poll(10), hook(null, 11)], now)).toEqual([
      { pullRequest, at: at(10), authorAgentId: null, source: "hook" },
    ]);
  });

  it("does not match a record on another pull request or outside the window", () => {
    const attributed = attributedComments([poll(10), hook(juno, 12, 909), hook(orin, 200)], now);
    expect(attributed).toContainEqual({
      pullRequest,
      at: at(10),
      authorAgentId: null,
      source: "poll",
    });
    expect(attributed).toContainEqual({
      pullRequest: { ...pullRequest, number: 909 },
      at: at(12),
      authorAgentId: juno,
      source: "hook",
    });
  });

  it("holds a fresh comment of the account until its hook could have recorded it", () => {
    const fresh = new Date(Date.UTC(2026, 11, 1, 10, 0, 30));
    // Polling saw Juno's comment before Juno's hook recorded it: it does not count yet.
    expect(attributedComments([poll(10)], fresh)).toEqual([]);
    expect(attributedComments([poll(10), hook(juno, 31)], fresh)).toEqual([
      { pullRequest, at: at(10), authorAgentId: juno, source: "hook" },
    ]);
    // Past the window no session recorded it, so it is anyone's.
    expect(attributedComments([poll(10)], now)).toEqual([
      { pullRequest, at: at(10), authorAgentId: null, source: "poll" },
    ]);
  });
});
