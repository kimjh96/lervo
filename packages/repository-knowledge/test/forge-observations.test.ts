import { describe, expect, it } from "vitest";

import {
  EMPTY_FORGE_OBSERVATION_LOG,
  FORGE_OBSERVATION_LIMIT,
  hookObservations,
  observedForgeEvents,
  parseForgeObservation,
  retainForgeObservations,
  reviewCommentsOn,
  type ForgeObservation,
  type ForgeObservationLog,
} from "../src/index.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const anchor = { kind: "pull_request", repository: "kimjh96/lervo", number: 908 } as const;
const pullRequest = { repository: "kimjh96/lervo", number: 908 };
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
const now = new Date(Date.UTC(2026, 11, 1, 10, 10, 0));
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

const hook = (agentId: string | null, occurredAt: string, number = 908): ForgeObservation => ({
  anchor: { ...anchor, number },
  event: "review_commented",
  agentId,
  source: "hook",
  occurredAt,
});
const poll = (
  occurredAt: string,
  ownAccount = true,
  forgeId = `PRR_${occurredAt.replace(/\W/gu, "")}`,
): ForgeObservation => ({
  anchor,
  event: "review_commented",
  agentId: null,
  source: "poll",
  occurredAt,
  forgeId,
  ownAccount,
});
const log = (
  observations: ForgeObservation[],
  overrides: Partial<ForgeObservationLog> = {},
): ForgeObservationLog => ({ ...EMPTY_FORGE_OBSERVATION_LOG, observations, ...overrides });

describe("forge observations", () => {
  it("records a command's events once their pull request or tag is known", () => {
    const events = observedForgeEvents("gh pr review 908 --approve && gh pr merge feature/x", {
      repository: "kimjh96/lervo",
      agentId: juno,
      occurredAt: at(1),
    });
    expect(hookObservations(events)).toEqual([hook(juno, at(1))]);
  });

  it("reads back only well-formed records, with no other field", () => {
    const record = poll(at(3));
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
});

describe("the observation log's bound", () => {
  it("keeps a polled review once, and nothing older than 7 days", () => {
    const kept = retainForgeObservations(log([poll(at(1))]), [poll(at(1)), poll(at(2))], now);
    expect(kept.observations.map((record) => record.occurredAt)).toEqual([at(1), at(2)]);
    const aged = retainForgeObservations(log([hook(juno, daysAgo(8))]), [hook(juno, at(5))], now);
    expect(aged.observations).toEqual([hook(juno, at(5))]);
    // The dropped hook record moves the watermark.
    expect(aged.hookEvictedThrough).toBe(daysAgo(8));
  });

  it("keeps a hook record after the oldest open review wait's since past 7 days, under the cap", () => {
    const open = log([hook(juno, daysAgo(8)), poll(daysAgo(8))], { keepHooksAfter: daysAgo(9) });
    const kept = retainForgeObservations(open, [], now);
    expect(kept.observations).toEqual([hook(juno, daysAgo(8))]);
    expect(kept.hookEvictedThrough).toBeNull();
  });

  it("drops the oldest first at 512 records, protected or not, and moves the watermark", () => {
    const many = Array.from({ length: FORGE_OBSERVATION_LIMIT + 2 }, (_, index) =>
      hook(
        juno,
        new Date(now.getTime() - (FORGE_OBSERVATION_LIMIT + 2 - index) * 1000).toISOString(),
      ),
    );
    const kept = retainForgeObservations(log([], { keepHooksAfter: daysAgo(1) }), many, now);
    expect(kept.observations).toHaveLength(FORGE_OBSERVATION_LIMIT);
    expect(kept.hookEvictedThrough).toBe(many[1]!.occurredAt);
  });
});

describe("review comment attribution", () => {
  const on = (observations: ForgeObservation[], overrides: Partial<ForgeObservationLog> = {}) =>
    reviewCommentsOn(log(observations, overrides), pullRequest, now);

  it("uses the hook's records alone when no poll ran, a session without an agent as anyone's", () => {
    expect(on([hook(juno, at(5)), hook(null, at(6)), hook(orin, at(7), 909)])).toEqual([
      { at: at(5), authorAgentId: juno },
      { at: at(6), authorAgentId: null },
    ]);
  });

  it("names the agent whose hook recorded a polled comment right after the forge made it", () => {
    expect(on([poll(at(10)), poll(at(20)), hook(orin, at(21)), hook(juno, at(11))])).toEqual([
      { at: at(10), authorAgentId: juno },
      { at: at(20), authorAgentId: orin },
    ]);
  });

  it("passes another account's comment as anyone's, and keeps every hook record", () => {
    expect(on([poll(at(10), false), hook(juno, at(11))])).toEqual([
      { at: at(10), authorAgentId: null },
      { at: at(11), authorAgentId: juno },
    ]);
  });

  it("holds a fresh comment of the account until its hook could have recorded it", () => {
    const fresh = new Date(Date.UTC(2026, 11, 1, 10, 0, 30));
    const read = (observations: ForgeObservation[]) =>
      reviewCommentsOn(log(observations), pullRequest, fresh);
    // Polling saw Juno's comment before Juno's hook recorded it: it does not count yet.
    expect(read([poll(at(10))])).toEqual([]);
    expect(read([poll(at(10)), hook(juno, at(31))])).toEqual([{ at: at(10), authorAgentId: juno }]);
    // Past the window no recording session made it: the shared account's, anyone's unless a holder
    // records none of its calls.
    expect(on([poll(at(10))])).toEqual([{ at: at(10), authorAgentId: null, sharedAccount: true }]);
  });

  it("calls the account's comment unattributed when the bound dropped its hook record", () => {
    // Juno's own review after since; the bound dropped Juno's hook record, and a poll sees it again.
    const kept = retainForgeObservations(
      log([hook(juno, daysAgo(8))]),
      [poll(daysAgo(8), true, "PRR_juno"), poll(daysAgo(8), false, "IC_owner")],
      now,
    );
    expect(kept.hookEvictedThrough).toBe(daysAgo(8));
    // The poll records were dropped too; read them as a later poll would add them back.
    const again = { ...kept, observations: [poll(daysAgo(8), true), poll(daysAgo(8), false, "x")] };
    expect(reviewCommentsOn(again, pullRequest, now)).toEqual([
      { at: daysAgo(8), authorAgentId: null, unattributed: true },
      // The owner's own account is not the shared one: anyone's, and it ends a wait.
      { at: daysAgo(8), authorAgentId: null },
    ]);
  });
});
