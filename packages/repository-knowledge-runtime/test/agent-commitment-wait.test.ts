import {
  EMPTY_FORGE_OBSERVATION_LOG,
  retainForgeObservations,
  reviewCommentsOn,
  unknownSessionWindow,
  agentMemoryHandOffText,
  agentMemoryItemId,
  anchorKey,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type Anchor,
  type AnchorState,
  type ForgeObservation,
  type PullRequestCiSummary,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  NO_CHECKS_MS,
  commitmentWaitOutcome,
  type CommitmentHistoryVersion,
  type CommitmentWaitInput,
  type ObservedReviewComment,
} from "../src/agent-commitment-wait.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const haru = `agt_${"c".repeat(24)}`;
const subject = "review/908";
const since = "2026-12-01T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(since) + minutes * 60_000).toISOString();
const pr: Anchor = { kind: "pull_request", repository: "o/r", number: 908 };
const head = "a".repeat(40);

const waitOn = (event: AgentMemoryWait["event"], anchor: Anchor | null = pr): AgentMemoryWait =>
  event === "room_answered"
    ? { event, anchor: null, fromAgentId: orin, conversationId: null, since }
    : { event, anchor, fromAgentId: null, conversationId: null, since };

function entry(
  agentId: string,
  kind: AgentMemoryEntry["kind"],
  recordedAt: string,
  extra: Partial<AgentMemoryEntry> = {},
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind,
    text: "Land the review.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [pr],
    closesOn: kind === "commitment" ? [pr] : [],
    level: "agent",
    recordedAt,
    ...extra,
  };
}

let nextVersion = 1;
const version = (value: AgentMemoryEntry, current = true): CommitmentHistoryVersion => ({
  itemId: agentMemoryItemId(value.agentId, value.subject),
  version: nextVersion++,
  entry: value,
  current,
});

/** A commitment held by `holder`, after the hand-offs `chain` names as [giver, receiver, minute]. */
function history(
  holder: string,
  wait: AgentMemoryWait,
  chain: [string, string, number][] = [],
): CommitmentHistoryVersion[] {
  const versions = chain.map(([giver, receiver, minute]) =>
    version(
      entry(giver, "decision", at(minute), { text: agentMemoryHandOffText(receiver) }),
      false,
    ),
  );
  return [...versions, version(entry(holder, "commitment", at(0), { waitsOn: wait }))];
}

function input(
  wait: AgentMemoryWait,
  overrides: Partial<CommitmentWaitInput> = {},
): CommitmentWaitInput {
  return {
    itemId: agentMemoryItemId(juno, subject),
    wait,
    anchorStates: new Map(),
    resumed: [],
    comments: [],
    history: history(juno, wait),
    historyComplete: true,
    now: new Date(at(1)),
    ...overrides,
  };
}

function prWith(
  state: "open" | "merged" | "closed",
  ci?: PullRequestCiSummary | null,
  anchor: Anchor = pr,
): Map<string, AnchorState> {
  return new Map([
    [
      anchorKey(anchor),
      {
        verdict: state === "open" ? "current" : "closed",
        anchor,
        now: {
          kind: "pull_request",
          pullRequest: {
            state,
            head,
            commitOnBranch: null,
            ...(ci === undefined ? {} : { ci }),
          },
        },
        checkedAtMs: 0,
      },
    ],
  ]);
}

const ci = (summary: Partial<PullRequestCiSummary>): PullRequestCiSummary => ({
  headSha: head,
  checkCount: 3,
  allCompleted: true,
  conclusion: "success",
  ...summary,
});

describe("whether a commitment's wait ended (ADR-0696)", () => {
  it("reads pull request and tag states, ending a state that held before the wait began", () => {
    const merged = waitOn("pr_merged");
    expect(commitmentWaitOutcome(input(merged, { anchorStates: prWith("merged") }))).toEqual({
      outcome: "ended",
    });
    expect(commitmentWaitOutcome(input(merged, { anchorStates: prWith("open") }))).toEqual({
      outcome: "waiting",
    });
    // A merged pull request never ends a pr_closed wait.
    expect(
      commitmentWaitOutcome(input(waitOn("pr_closed"), { anchorStates: prWith("merged") })),
    ).toEqual({ outcome: "waiting" });
    const unverified = new Map([
      [
        anchorKey(pr),
        { verdict: "unverified", anchor: pr, reason: "forge_unreachable", checkedAtMs: 0 } as const,
      ],
    ]);
    expect(commitmentWaitOutcome(input(merged, { anchorStates: unverified }))).toEqual({
      outcome: "unchecked",
      reason: "forge_unreachable",
    });
  });

  it("decides ci_completed from the head's CI summary, and waits until there is one", () => {
    const wait = waitOn("ci_completed");
    const outcome = (states: Map<string, AnchorState>, minutes = 1) =>
      commitmentWaitOutcome(input(wait, { anchorStates: states, now: new Date(at(minutes)) }));
    expect(outcome(prWith("open"))).toEqual({ outcome: "waiting" });
    // Finished checks end it, passed or failed, even when they finished before the wait began.
    expect(outcome(prWith("open", ci({})))).toEqual({ outcome: "ended" });
    expect(outcome(prWith("open", ci({ conclusion: "failure" })))).toEqual({ outcome: "ended" });
    expect(outcome(prWith("open", ci({ allCompleted: false, conclusion: null })))).toEqual({
      outcome: "waiting",
    });
    // A head with no checks waits, and is unchecked once 10 minutes passed since the wait began.
    const none = prWith("open", ci({ checkCount: 0, allCompleted: false, conclusion: null }));
    expect(outcome(none, 9)).toEqual({ outcome: "waiting" });
    expect(outcome(none, NO_CHECKS_MS / 60_000)).toEqual({
      outcome: "unchecked",
      reason: "no_checks",
    });
    // A run on another commit than the one the wait names, or than the head, never ends it.
    const named: Anchor = { ...pr, commit: "b".repeat(40) } as Anchor;
    expect(
      commitmentWaitOutcome(
        input(waitOn("ci_completed", named), { anchorStates: prWith("open", ci({}), named) }),
      ),
    ).toEqual({ outcome: "unchecked", reason: "checks_other_commit" });
    expect(outcome(prWith("open", ci({ headSha: "c".repeat(40) })))).toEqual({
      outcome: "unchecked",
      reason: "checks_other_commit",
    });
    // A commit the forge does not know, as after a force-push, is named.
    expect(outcome(prWith("open", null))).toEqual({
      outcome: "unchecked",
      reason: "commit_unknown",
    });
    // A merged or closed pull request's checks are not read: named, never a silent stall.
    expect(outcome(prWith("merged"))).toEqual({
      outcome: "unchecked",
      reason: "pull_request_ended",
    });
    expect(outcome(prWith("closed"))).toEqual({
      outcome: "unchecked",
      reason: "pull_request_ended",
    });
  });

  it("ends review_commented on a review after since that no holder made while it held it", () => {
    const wait = waitOn("review_commented");
    const outcome = (comments: ObservedReviewComment[], chain: [string, string, number][] = []) =>
      commitmentWaitOutcome(
        input(wait, {
          comments,
          itemId: agentMemoryItemId(chain.at(-1)?.[1] ?? juno, subject),
          history: history(chain.at(-1)?.[1] ?? juno, wait, chain),
        }),
      );
    // The holder's own request for re-review, and anything before since, end nothing.
    expect(outcome([{ at: at(5), authorAgentId: juno }])).toEqual({ outcome: "waiting" });
    expect(outcome([{ at: at(-5), authorAgentId: orin }])).toEqual({ outcome: "waiting" });
    expect(outcome([{ at: at(5), authorAgentId: orin }])).toEqual({ outcome: "ended" });
    // Seen only by polling, with no session to attribute it to: it ends the wait.
    expect(outcome([{ at: at(5), authorAgentId: null }])).toEqual({ outcome: "ended" });
    // Juno handed to Haru at minute 10: Juno's comment before it is excluded, after it counts.
    const handed: [string, string, number][] = [[juno, haru, 10]];
    expect(outcome([{ at: at(5), authorAgentId: juno }], handed)).toEqual({ outcome: "waiting" });
    expect(outcome([{ at: at(15), authorAgentId: juno }], handed)).toEqual({ outcome: "ended" });
    // The receiver's own review from before it received the commitment counts.
    expect(outcome([{ at: at(5), authorAgentId: haru }], handed)).toEqual({ outcome: "ended" });
    expect(outcome([{ at: at(15), authorAgentId: haru }], handed)).toEqual({ outcome: "waiting" });
    // Juno to Haru to Juno: both of Juno's periods are excluded; Haru's between them counts.
    const back: [string, string, number][] = [
      [juno, haru, 10],
      [haru, juno, 20],
    ];
    expect(outcome([{ at: at(5), authorAgentId: juno }], back)).toEqual({ outcome: "waiting" });
    expect(outcome([{ at: at(25), authorAgentId: juno }], back)).toEqual({ outcome: "waiting" });
    expect(outcome([{ at: at(15), authorAgentId: juno }], back)).toEqual({ outcome: "ended" });
    expect(outcome([{ at: at(15), authorAgentId: haru }], back)).toEqual({ outcome: "waiting" });
  });

  it("leaves a review wait unchecked when its observations cannot settle it", () => {
    const wait = waitOn("review_commented");
    const outcome = (comments: ObservedReviewComment[] | null) =>
      commitmentWaitOutcome(input(wait, { comments }));
    expect(outcome(null)).toEqual({ outcome: "unchecked", reason: "observations_unreadable" });
    // Polled as the shared account's before the file dropped a hook record: maybe the holder's.
    const dropped: ObservedReviewComment = { at: at(5), authorAgentId: null, unattributed: true };
    expect(outcome([dropped])).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
    // Another agent's review, or one no session wrote, still ends it.
    expect(outcome([dropped, { at: at(6), authorAgentId: orin }])).toEqual({ outcome: "ended" });
    expect(outcome([dropped, { at: at(6), authorAgentId: null }])).toEqual({ outcome: "ended" });
    // The holder's own comment leaves the dropped one undecided.
    expect(outcome([dropped, { at: at(6), authorAgentId: juno }])).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
    // Before since, it is not read at all.
    expect(outcome([{ ...dropped, at: at(-5) }])).toEqual({ outcome: "waiting" });
  });

  it("never ends the holder's wait on its own review whose hook record the log dropped", () => {
    const wait = waitOn("review_commented");
    const review = {
      anchor: { kind: "pull_request" as const, repository: "o/r", number: 908 },
      event: "review_commented" as const,
      occurredAt: at(5),
    };
    const now = new Date(Date.parse(since) + 9 * 86_400_000);
    // Juno, the holder, reviewed after since; 9 days on, the bound drops Juno's hook record.
    const log = retainForgeObservations(
      EMPTY_FORGE_OBSERVATION_LOG,
      [{ ...review, agentId: juno, source: "hook" }],
      now,
    );
    // A poll sees the review again, as the shared account's, with no hook record left.
    const polled = retainForgeObservations(
      log,
      [{ ...review, agentId: null, source: "poll", forgeId: "PRR_1", ownAccount: true }],
      new Date(at(6)),
    );
    const comments = reviewCommentsOn(polled, { repository: "o/r", number: 908 });
    expect(commitmentWaitOutcome(input(wait, { comments, now }))).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("never ends the holder's wait when its command overlaps another agent's on the pull request", () => {
    // Juno's example: Orin's review at 3 s from a command running 0-5 s; Juno, the holder, comments
    // at 4 s from a command that started at 2 s and still runs.
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const second = (value: number) => new Date(Date.parse(at(1)) + value * 1000).toISOString();
    const hook = (agentId: string, start: number, end?: number) => ({
      anchor: pull,
      event: "review_commented" as const,
      agentId,
      source: "hook" as const,
      occurredAt: second(start),
      toolUseId: `toolu_${agentId}`,
      ...(end === undefined ? {} : { endedAt: second(end) }),
    });
    const poll = (value: number) => ({
      anchor: pull,
      event: "review_commented" as const,
      agentId: null,
      source: "poll" as const,
      occurredAt: second(value),
      forgeId: `PRR_${value}`,
      ownAccount: true,
    });
    const log = {
      ...EMPTY_FORGE_OBSERVATION_LOG,
      observations: [hook(orin, 0, 5), hook(juno, 2), poll(3), poll(4)],
    };
    const comments = reviewCommentsOn(log, { repository: "o/r", number: 908 });
    expect(commitmentWaitOutcome(input(wait, { comments }))).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("ends a wait on the owner's web review, and never on a review a Codex holder may have made", () => {
    const wait = waitOn("review_commented");
    const owner: ObservedReviewComment = { at: at(5), authorAgentId: null, sharedAccount: true };
    // No agent's session was posting or calling the forge then: someone else's, such as the owner.
    expect(commitmentWaitOutcome(input(wait, { comments: [owner] }))).toEqual({ outcome: "ended" });
    // Juno, the holder, works through a provider that records none of its own calls.
    expect(
      commitmentWaitOutcome(input(wait, { comments: [owner], unrecordedAgents: new Set([juno]) })),
    ).toEqual({ outcome: "unchecked", reason: "observation_unattributed" });
    // Another provider's agent outside the chain changes nothing.
    expect(
      commitmentWaitOutcome(input(wait, { comments: [owner], unrecordedAgents: new Set([orin]) })),
    ).toEqual({ outcome: "ended" });
  });

  it("never ends a wait on an owner review posted while an agent's window was open", () => {
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const log = {
      ...EMPTY_FORGE_OBSERVATION_LOG,
      observations: [
        // Juno's `curl` to the API ran from minute 4 to 6; the owner reviewed at minute 5.
        {
          anchor: null,
          event: "forge_call" as const,
          agentId: juno,
          source: "hook" as const,
          occurredAt: at(4),
          endedAt: at(6),
          toolUseId: "toolu_curl",
        },
        {
          anchor: pull,
          event: "review_commented" as const,
          agentId: null,
          source: "poll" as const,
          occurredAt: at(5),
          forgeId: "PRR_owner",
          ownAccount: true,
        },
      ],
    };
    const comments = reviewCommentsOn(log, { repository: "o/r", number: 908 });
    expect(commitmentWaitOutcome(input(wait, { comments }))).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("ends a wait on the owner terminal's comment only while no agent's window is open", () => {
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const owner = {
      anchor: pull,
      event: "review_commented" as const,
      agentId: null,
      source: "hook" as const,
      occurredAt: at(4),
      endedAt: at(6),
      toolUseId: "toolu_owner",
    };
    const review = {
      anchor: pull,
      event: "review_commented" as const,
      agentId: null,
      source: "poll" as const,
      occurredAt: at(5),
      forgeId: "PRR_owner",
      ownAccount: true,
    };
    const outcome = (observations: ForgeObservation[]) =>
      commitmentWaitOutcome(
        input(wait, {
          comments: reviewCommentsOn(
            { ...EMPTY_FORGE_OBSERVATION_LOG, observations },
            { repository: "o/r", number: 908 },
          ),
        }),
      );
    expect(outcome([owner, review])).toEqual({ outcome: "ended" });
    const curl = {
      anchor: null,
      event: "forge_call" as const,
      agentId: juno,
      source: "hook" as const,
      occurredAt: at(3),
      endedAt: at(7),
      toolUseId: "toolu_curl",
    };
    expect(outcome([owner, review, curl])).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("never ends a wait on a comment inside a window of a session whose launch record did not read", () => {
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const review: ForgeObservation = {
      anchor: pull,
      event: "review_commented",
      agentId: null,
      source: "poll",
      occurredAt: at(5),
      forgeId: "PRR_unknown",
      ownAccount: true,
    };
    // The session may be the holder's own: an unreadable launch record is never no record.
    const unknown = { ...unknownSessionWindow(at(3), "toolu_unknown"), endedAt: at(7) };
    const outcome = (observations: ForgeObservation[]) =>
      commitmentWaitOutcome(
        input(wait, {
          comments: reviewCommentsOn(
            { ...EMPTY_FORGE_OBSERVATION_LOG, observations },
            { repository: "o/r", number: 908 },
          ),
        }),
      );
    expect(outcome([review])).toEqual({ outcome: "ended" });
    expect(outcome([review, unknown])).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("never ends a holder's wait on its own comment the forge stamped beside another agent's command", () => {
    // Juno's example: the holder ran 0-5 s, the forge stamped its comment at 8 s, Orin ran 7-12 s.
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const second = (value: number) => new Date(Date.parse(at(1)) + value * 1000).toISOString();
    const record = (agentId: string, start: number, end: number): ForgeObservation => ({
      anchor: pull,
      event: "review_commented",
      agentId,
      source: "hook",
      occurredAt: second(start),
      endedAt: second(end),
      toolUseId: `toolu_${agentId}_${start}`,
    });
    const comment: ForgeObservation = {
      anchor: pull,
      event: "review_commented",
      agentId: null,
      source: "poll",
      occurredAt: second(8),
      forgeId: "PRR_8",
      ownAccount: true,
    };
    const comments = reviewCommentsOn(
      {
        ...EMPTY_FORGE_OBSERVATION_LOG,
        observations: [record(juno, 0, 5), record(orin, 7, 12), comment],
      },
      { repository: "o/r", number: 908 },
    );
    expect(commitmentWaitOutcome(input(wait, { comments }))).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("keeps the holder's wait when its one command made two comments beside another agent's", () => {
    const wait = waitOn("review_commented");
    const pull = { kind: "pull_request" as const, repository: "o/r", number: 908 };
    const second = (value: number) => new Date(Date.parse(at(1)) + value * 1000).toISOString();
    const record = (agentId: string, start: number, end?: number): ForgeObservation => ({
      anchor: pull,
      event: "review_commented",
      agentId,
      source: "hook",
      occurredAt: second(start),
      toolUseId: `toolu_${agentId}_${start}`,
      ...(end === undefined ? {} : { endedAt: second(end) }),
    });
    const poll = (value: number): ForgeObservation => ({
      anchor: pull,
      event: "review_commented",
      agentId: null,
      source: "poll",
      occurredAt: second(value),
      forgeId: `PRR_${value}`,
      ownAccount: true,
    });
    const commentsBeside = (orinStart: number, orinEnd: number) =>
      reviewCommentsOn(
        {
          ...EMPTY_FORGE_OBSERVATION_LOG,
          observations: [record(juno, 0), record(orin, orinStart, orinEnd), poll(10), poll(20)],
        },
        { repository: "o/r", number: 908 },
      );
    // Juno, the holder, posts a review and its comment in one call; Orin's call is 10 s+ away.
    const comments = commentsBeside(31, 34);
    expect(comments.map((comment) => comment.authorAgentId)).toEqual([juno, juno]);
    expect(commitmentWaitOutcome(input(wait, { comments }))).toEqual({ outcome: "waiting" });
    // Orin's call ending within the clock skew of the comments makes them nobody's: never ended.
    expect(commitmentWaitOutcome(input(wait, { comments: commentsBeside(11, 14) }))).toEqual({
      outcome: "unchecked",
      reason: "observation_unattributed",
    });
  });

  it("keeps a review wait event resume ended, after the log dropped its comment", () => {
    const wait = waitOn("review_commented");
    const resumed = (occurredAt: string) => [
      {
        itemId: agentMemoryItemId(juno, subject),
        event: "review_commented" as const,
        fromAgentId: null,
        occurredAt,
      },
    ];
    expect(commitmentWaitOutcome(input(wait, { comments: [], resumed: resumed(at(5)) }))).toEqual({
      outcome: "ended",
    });
    // A record from before the wait began ends nothing.
    expect(commitmentWaitOutcome(input(wait, { comments: [], resumed: resumed(at(-5)) }))).toEqual({
      outcome: "waiting",
    });
  });

  it("calls a review wait whose hand-off chain was cut at the history bound unchecked", () => {
    const wait = waitOn("review_commented");
    const cut = (comments: ObservedReviewComment[]) =>
      commitmentWaitOutcome(input(wait, { comments, historyComplete: false }));
    // An attributed comment could be an earlier holder's own, which the cut chain hides.
    expect(cut([{ at: at(5), authorAgentId: orin }])).toEqual({
      outcome: "unchecked",
      reason: "handoff_chain_unreadable",
    });
    // One no session wrote ends it whatever the chain; with none after since, nothing is needed.
    expect(cut([{ at: at(5), authorAgentId: null }])).toEqual({ outcome: "ended" });
    expect(cut([{ at: at(-5), authorAgentId: orin }])).toEqual({ outcome: "waiting" });
  });

  it("ends room_answered only on a resumed record from the awaited agent after since", () => {
    const wait = waitOn("room_answered", null);
    const record = (fromAgentId: string, occurredAt: string) => ({
      itemId: agentMemoryItemId(juno, subject),
      event: "room_answered" as const,
      fromAgentId,
      occurredAt,
    });
    const outcome = (resumed: ReturnType<typeof record>[]) =>
      commitmentWaitOutcome(input(wait, { resumed }));
    expect(outcome([record(orin, at(5))])).toEqual({ outcome: "ended" });
    expect(outcome([record(haru, at(5))])).toEqual({ outcome: "waiting" });
    expect(outcome([record(orin, at(-5))])).toEqual({ outcome: "waiting" });
  });

  it("calls a wait two agents hold after an unfinished hand-off unchecked", () => {
    const wait = waitOn("review_commented");
    const both = [
      version(entry(juno, "commitment", at(0), { waitsOn: wait })),
      version(entry(haru, "commitment", at(10), { waitsOn: wait })),
    ];
    // The giver's comment never ends the receiver's wait while the hand-off is unfinished.
    expect(
      commitmentWaitOutcome(
        input(wait, {
          itemId: agentMemoryItemId(haru, subject),
          history: both,
          comments: [{ at: at(5), authorAgentId: juno }],
        }),
      ),
    ).toEqual({ outcome: "unchecked", reason: "handoff_incomplete" });
    // The same subject with a different wait is two agents' separate work.
    const separate = [
      version(entry(juno, "commitment", at(0), { waitsOn: { ...wait, since: at(1) } })),
      version(entry(haru, "commitment", at(10), { waitsOn: wait })),
    ];
    expect(
      commitmentWaitOutcome(
        input(wait, { itemId: agentMemoryItemId(haru, subject), history: separate }),
      ),
    ).toEqual({ outcome: "waiting" });
  });
});
