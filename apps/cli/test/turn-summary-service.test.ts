import type { EventEnvelope } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { summarizeSessionTurns, summarizeWorkspaceTurns } from "../src/turn-summary-service.js";

const digest = `sha256:${"a".repeat(64)}`;
const other = `sha256:${"b".repeat(64)}`;
let seq = 0;

/** A record as the store returns it; only the fields the summary reads matter. */
function event(type: string, atMs: number, payload: Record<string, unknown>, eventId?: string) {
  seq += 1;
  return {
    seq,
    eventId: eventId ?? `evt_${seq.toString().padStart(8, "0")}`,
    type,
    occurredAt: new Date(atMs).toISOString(),
    payload,
  } as unknown as EventEnvelope;
}

const usage = (atMs: number, sessionDigest: string, cost: number | null) =>
  event("resource.usage.recorded", atMs, {
    hostedSession: { provider: "claude", providerSessionDigest: sessionDigest },
    usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 },
    costUsd: cost,
  });

describe("turn summaries from a session's records", () => {
  it("matches each turn to its prompt's context and reads what the core recorded", () => {
    const first = event(
      "terminal.context.prepared",
      10_500,
      { providerSessionDigest: digest, workstreamRevision: 5 },
      "evt_context_one",
    );
    const observed = event(
      "terminal.turn.observed",
      20_000,
      {
        contextEventId: "evt_context_one",
        referenceCount: 2,
        repositoryChanged: true,
        finalWorkstreamRevision: 6,
        completionResult: "allowed",
      },
      "evt_turn_one",
    );
    const searched = ["docs/a.md", "docs/b.md"].map((path) =>
      event("context.selected", 12_000, {
        contextEventId: "evt_context_one",
        origin: "agent_query",
        path,
      }),
    );
    const given = event("context.selected", 10_600, {
      contextEventId: "evt_context_one",
      origin: "managed_turn",
      path: "docs/rules.md",
    });
    const second = event(
      "terminal.context.prepared",
      40_200,
      { providerSessionDigest: digest, workstreamRevision: 6 },
      "evt_context_two",
    );
    const stopped = event("terminal.turn.observed", 45_000, {
      contextEventId: "evt_context_two",
      completionResult: "not_checked",
      ending: "next_prompt",
      repositoryChanged: false,
    });
    const change = event("repository.change.completed", 20_001, {
      sourceEventId: "evt_turn_one",
      changedPathCount: 3,
    });
    const result = summarizeSessionTurns(
      {
        session: [first, given, ...searched, observed, second, stopped],
        usage: [usage(19_000, digest, 0.25), usage(21_000, digest, 0.05), usage(19_500, other, 9)],
        changes: [change],
      },
      digest,
      [{ startedAtMs: 10_000 }, { startedAtMs: 40_000 }, { startedAtMs: 90_000 }],
    );
    expect(result.turns).toEqual([
      {
        given: { documents: 1, workstreamRevision: 5 },
        searched: { documents: 2, paths: ["docs/a.md", "docs/b.md"] },
        cited: 2,
        outcome: {
          repositoryChanged: true,
          changedPaths: 3,
          workstreamRevision: 6,
          completion: "allowed",
        },
        usage: { inputTokens: 2000, cachedInputTokens: 1600, outputTokens: 100, costUsd: 0.3 },
      },
      {
        given: { documents: 0, workstreamRevision: 6 },
        searched: { documents: 0, paths: [] },
        cited: 0,
        outcome: { repositoryChanged: false, completion: "not_checked", ending: "next_prompt" },
      },
      // The core recorded no prompt for this turn.
      null,
    ]);
  });

  it("says a settled turn's change was unobserved, not that nothing changed (ADR-0669)", () => {
    const context = event("terminal.context.prepared", 1_000, { providerSessionDigest: digest });
    const settled = event("terminal.turn.observed", 2_000, {
      contextEventId: context.eventId,
      completionResult: "not_checked",
      ending: "next_prompt",
      repositoryObservation: "unobserved",
      repositoryUnobservedReason: "cached_base_boundary",
    });
    const [turn] = summarizeSessionTurns(
      { session: [context, settled], usage: [], changes: [] },
      digest,
      [{ startedAtMs: 500 }],
    ).turns;
    expect(turn?.outcome).toEqual({
      repositoryChanged: false,
      completion: "not_checked",
      ending: "next_prompt",
      repositoryObservation: "unobserved",
    });
  });

  it("leaves out a cost any of the turn's results did not report", () => {
    const context = event("terminal.context.prepared", 1_000, { providerSessionDigest: digest });
    const [turn] = summarizeSessionTurns(
      {
        session: [context],
        usage: [usage(2_000, digest, 0.1), usage(3_000, digest, null)],
        changes: [],
      },
      digest,
      [{ startedAtMs: 1_000 }],
    ).turns;
    expect(turn?.usage).toEqual({ inputTokens: 2000, cachedInputTokens: 1600, outputTokens: 100 });
    expect(turn?.outcome).toEqual({ repositoryChanged: false, completion: "not_checked" });
  });

  it("counts only the usage before a turn's end", () => {
    const context = event("terminal.context.prepared", 1_000, { providerSessionDigest: digest });
    const [turn] = summarizeSessionTurns(
      {
        session: [context],
        usage: [usage(2_000, digest, 0.1), usage(12_500, digest, 0.2), usage(13_000, digest, 0.4)],
        changes: [],
      },
      digest,
      [{ startedAtMs: 1_000, endedAtMs: 13_000 }],
    ).turns;
    // The turn's own records reach its end; the clock skew applies only before its message.
    expect(turn?.usage?.costUsd).toBeCloseTo(0.3);
  });

  it("finds the context of a turn shorter than the clock skew", () => {
    const context = event("terminal.context.prepared", 1_400, { providerSessionDigest: digest });
    const [turn] = summarizeSessionTurns({ session: [context], usage: [], changes: [] }, digest, [
      { startedAtMs: 1_000, endedAtMs: 4_800 },
    ]).turns;
    expect(turn).not.toBeNull();
  });

  it("takes a context before the message only when none follows, and then the latest", () => {
    const context = (atMs: number, workstreamRevision: number) =>
      event("terminal.context.prepared", atMs, {
        providerSessionDigest: digest,
        workstreamRevision,
      });
    const [following, preceding] = summarizeSessionTurns(
      {
        session: [context(8_000, 1), context(10_300, 2), context(16_000, 3), context(19_000, 4)],
        usage: [],
        changes: [],
      },
      digest,
      [
        // The previous turn's context falls within the skew, but this turn's own follows.
        { startedAtMs: 10_000, endedAtMs: 18_000 },
        // The interface shows this message after the prompt's context was recorded.
        { startedAtMs: 20_000, endedAtMs: 30_000 },
      ],
    ).turns;
    expect(following?.given.workstreamRevision).toBe(2);
    expect(preceding?.given.workstreamRevision).toBe(4);
  });

  it("reaches back to the previous turn's end when the interface names it", () => {
    const hidden = event("terminal.context.prepared", 12_000, {
      providerSessionDigest: digest,
      workstreamRevision: 4,
    });
    const session = { session: [hidden], usage: [], changes: [] };
    // A prompt the timeline does not show started the turn 8 s before its visible message.
    expect(
      summarizeSessionTurns(session, digest, [{ startedAtMs: 20_000, endedAtMs: 30_000 }]).turns,
    ).toEqual([null]);
    const [turn] = summarizeSessionTurns(session, digest, [
      { startedAtMs: 20_000, endedAtMs: 30_000, previousEndedAtMs: 11_000 },
    ]).turns;
    expect(turn?.given.workstreamRevision).toBe(4);
  });

  it.each([
    ["after the message", 20_001],
    ["not an instant", -1],
  ])("refuses a previous turn's end %s", async (_, previousEndedAtMs) => {
    await expect(
      summarizeWorkspaceTurns({
        workspaceId: "wsp_one",
        turns: [{ startedAtMs: 20_000, previousEndedAtMs }],
      }),
    ).rejects.toMatchObject({ code: "turn_summary_invalid" });
  });

  it("counts the owner rules delivered and reached in each turn, not rules not yet due", () => {
    const context = (id: string, atMs: number) =>
      event("terminal.context.prepared", atMs, { providerSessionDigest: digest }, id);
    const [a, b, c, d] = ["a", "b", "c", "d"].map((letter) => `rule_${letter.repeat(24)}`) as [
      string,
      string,
      string,
      string,
    ];
    const delivery = (
      atMs: number,
      turnDigest: string,
      loadedRuleIds: string[],
      omittedRules: { itemId: string; reason: string }[] = [],
      trigger = "tool_call",
    ) =>
      event("knowledge.delivery.recorded", atMs, {
        turnDigest,
        trigger,
        loadedRuleIds,
        omittedRules,
      });
    const reached = (turnDigest: string, observedRuleIds: string[]) =>
      event("knowledge.delivery.observed", 99_000, { turnDigest, observedRuleIds });
    const result = summarizeSessionTurns(
      {
        session: [context("evt_r1", 60_000), context("evt_r2", 70_000), context("evt_r3", 80_000)],
        usage: [],
        changes: [],
        deliveries: {
          recorded: [
            // Turn 1: the prompt carries rule a; a read later carries b. Rule c was cut by the
            // budget at the prompt, then delivered with the commit, so it was not left out. Rule d
            // was cut and never delivered. A rule out of scope is in no delivery at all.
            delivery(
              60_100,
              "t1",
              [a],
              [
                { itemId: c, reason: "character_limit" },
                { itemId: d, reason: "character_limit" },
              ],
            ),
            delivery(61_000, "t1b", [b], [{ itemId: a, reason: "not_applicable" }]),
            delivery(62_000, "t1c", [c]),
            // Turn 2 delivers nothing: every rule it could need was already given.
          ],
          observed: [reached("t1", [a]), reached("t1c", [c]), reached("t9", [b])],
          observable: true,
        },
      },
      digest,
      [60_000, 70_000, 80_000].map((startedAtMs) => ({ startedAtMs })),
    );
    expect(result.turns.map((turn) => turn?.given.ownerRules)).toEqual([
      { prepared: 3, omitted: 1, reached: 2 },
      undefined,
      undefined,
    ]);
    // The session start's delivery precedes the first prompt and counts in the session's first
    // turn only; a later turn's window never takes it.
    const opening = summarizeSessionTurns(
      {
        session: [context("evt_s1", 50_000), context("evt_s2", 70_000)],
        usage: [],
        changes: [],
        deliveries: {
          recorded: [delivery(40_000, "t0", [a], [], "session_start")],
          observed: [reached("t0", [a])],
          observable: true,
        },
      },
      digest,
      [50_000, 70_000].map((startedAtMs) => ({ startedAtMs })),
    );
    expect(opening.turns.map((turn) => turn?.given.ownerRules)).toEqual([
      { prepared: 1, omitted: 0, reached: 1 },
      undefined,
    ]);
    // ADR-0728: rules a hosted launch put in the system prompt count apart from hook deliveries,
    // and in the session's first turn, as a session start's do.
    const launched = summarizeSessionTurns(
      {
        session: [context("evt_l1", 50_000), context("evt_l2", 70_000)],
        usage: [],
        changes: [],
        deliveries: {
          recorded: [
            delivery(40_000, "tl", [a, b], [], "launch"),
            delivery(50_100, "tl1", [c], [], "tool_call"),
          ],
          observed: [reached("tl1", [c])],
          observable: true,
        },
      },
      digest,
      [50_000, 70_000].map((startedAtMs) => ({ startedAtMs })),
    );
    expect(launched.turns.map((turn) => turn?.given.ownerRules)).toEqual([
      { prepared: 1, omitted: 0, reached: 1, atLaunch: 2 },
      undefined,
    ]);
    // An adapter that cannot observe reach leaves `reached` out: unobserved is unknown, not 0.
    const unobservable = summarizeSessionTurns(
      {
        session: [context("evt_u1", 85_000)],
        usage: [],
        changes: [],
        deliveries: { recorded: [delivery(85_100, "tu", [a, b])], observed: [], observable: false },
      },
      digest,
      [{ startedAtMs: 85_000 }],
    );
    expect(unobservable.turns[0]?.given.ownerRules).toEqual({ prepared: 2, omitted: 0 });
    // Without the knowledge store's records, Lervo shows no rule counts rather than a guess.
    const unrecorded = summarizeSessionTurns(
      { session: [context("evt_r4", 90_000)], usage: [], changes: [] },
      digest,
      [{ startedAtMs: 90_000 }],
    );
    expect(unrecorded.turns[0]?.given.ownerRules).toBeUndefined();
  });
});
