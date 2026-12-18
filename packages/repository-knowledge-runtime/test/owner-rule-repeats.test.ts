import { describe, expect, it } from "vitest";

import {
  ownerRuleEscalations,
  ownerRuleRepeats,
  ownerRuleRepeatStep,
  turnViolationEvidenceDigest,
} from "../src/owner-rule-repeats.js";
import type { TurnJudgmentEntry, TurnJudgmentViolation } from "../src/owner-rule-turn-judgments.js";

const JUNO = "agt_388738b43249642ffb233d54";
const EREN = "agt_d4a83712b4cc437eb138faf2";
const MIRA = "agt_5b74b2b6799766872dcc9d18";
const SENA = "agt_be548d14c6350795b077e9c4";
const ORIN = "agt_ab627359503e5fd69cd4a9b2";
const LANGUAGE = "rule_c57d6e8be3fe72776cb83c26";
const RECONCILE = "rule_f6e52295867557027b02aa7c";
const HANDOVER = "rule_5a63f6742d2f8d6e96164197";
// A check's answer names only its verdict, so every confirmed violation shares one check digest.
const CHECK = `sha256:${"c".repeat(64)}`;

function violation(
  ruleId: string,
  index: number,
  quote: string,
  kind: TurnJudgmentViolation["kind"] = "message",
): TurnJudgmentViolation {
  return {
    ruleId,
    kind,
    index,
    quote,
    judgmentDigest: `sha256:${"a".repeat(64)}`,
    checkDigest: CHECK,
  };
}

function entry(
  at: string,
  agentId: string | null,
  violations: TurnJudgmentViolation[],
  extra: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry {
  return {
    turnKey: `turn:${agentId ?? "none"}:${at}`,
    at,
    updatedAt: at,
    agentId,
    sessionDigest: `sha256:${agentId ?? "none"}`,
    turnDigest: `sha256:${at}`,
    provider: "claude",
    judge: null,
    status: "judged",
    rules: [...new Set(violations.map((item) => item.ruleId))].map((ruleId) => ({
      ruleId,
      contentHash: `sha256:${"b".repeat(64)}`,
      result: "violated" as const,
    })),
    violations,
    transcript: null,
    ...extra,
  };
}

// The confirmed violations the host's judgment record held from 13:43 to 14:31 on 2026-12-06, as
// ADR-0744 replays them: the times, agents, rules, kinds, and indexes as recorded, the quotes made up.
const replay = [
  entry("2026-12-06T13:45:53.198Z", SENA, [violation(RECONCILE, 3, "Done for this turn.")]),
  entry("2026-12-06T13:50:53.902Z", JUNO, [violation(LANGUAGE, 0, "Reading the hook first.")]),
  entry("2026-12-06T13:52:04.569Z", JUNO, [violation(LANGUAGE, 0, "Now the tests.")]),
  entry("2026-12-06T14:04:40.454Z", MIRA, [violation(LANGUAGE, 1, "Checking the layout.")]),
  entry("2026-12-06T14:08:07.012Z", EREN, [violation(LANGUAGE, 2, "Opening the draft.")]),
  entry("2026-12-06T14:14:06.405Z", EREN, [violation(LANGUAGE, 2, "Rebasing.")]),
  entry("2026-12-06T14:16:15.385Z", JUNO, [violation(LANGUAGE, 5, "Pushing the fix.")]),
  entry("2026-12-06T14:16:22.505Z", MIRA, [
    violation(LANGUAGE, 1, "First English line."),
    violation(LANGUAGE, 2, "Second English line."),
  ]),
  entry("2026-12-06T14:21:08.158Z", MIRA, [violation(LANGUAGE, 1, "Sending the mock.")]),
  entry("2026-12-06T14:22:05.612Z", EREN, [violation(LANGUAGE, 3, "CI is green.")]),
  entry("2026-12-06T14:23:39.439Z", MIRA, [violation(HANDOVER, 0, "handoff: Eren", "action")]),
  entry("2026-12-06T14:25:58.684Z", EREN, [violation(LANGUAGE, 4, "Merged.")]),
  entry("2026-12-06T14:26:16.842Z", JUNO, [violation(LANGUAGE, 3, "Next item.")]),
  entry("2026-12-06T14:29:25.614Z", ORIN, [violation(LANGUAGE, 2, "Approved.")]),
];

const stepAt = (agentId: string, ruleId: string, at: string) =>
  ownerRuleRepeats(replay, new Date(at)).find(
    (repeat) => repeat.agentId === agentId && repeat.ruleId === ruleId,
  )?.step;

describe("repeated owner-rule violations (ADR-0744)", () => {
  it("steps up per agent and rule as the replayed record of 2026-12-06 did", () => {
    expect(stepAt(JUNO, LANGUAGE, "2026-12-06T13:50:53.902Z")).toBe(1);
    expect(stepAt(JUNO, LANGUAGE, "2026-12-06T13:52:04.569Z")).toBe(2);
    expect(stepAt(JUNO, LANGUAGE, "2026-12-06T14:16:15.384Z")).toBe(2);
    expect(stepAt(JUNO, LANGUAGE, "2026-12-06T14:16:15.385Z")).toBe(3);
    expect(stepAt(EREN, LANGUAGE, "2026-12-06T14:14:06.405Z")).toBe(2);
    expect(stepAt(EREN, LANGUAGE, "2026-12-06T14:22:05.612Z")).toBe(3);
    expect(stepAt(MIRA, LANGUAGE, "2026-12-06T14:16:22.505Z")).toBe(2);
    // The record holds a third language turn of Mira's, which the ADR's replay sentence left out.
    expect(stepAt(MIRA, LANGUAGE, "2026-12-06T14:21:08.158Z")).toBe(3);
    // Another rule of the same agent starts its own count.
    expect(stepAt(MIRA, HANDOVER, "2026-12-06T14:31:00.000Z")).toBe(1);
    expect(stepAt(SENA, RECONCILE, "2026-12-06T14:31:00.000Z")).toBe(1);
    expect(stepAt(ORIN, LANGUAGE, "2026-12-06T14:31:00.000Z")).toBe(1);

    expect(
      ownerRuleEscalations(
        replay,
        Date.parse("2026-12-06T00:00:00.000Z"),
        Date.parse("2026-12-07T00:00:00.000Z"),
      ),
    ).toEqual([
      { agentId: JUNO, ruleId: LANGUAGE, step: 3, reachedAt: "2026-12-06T14:16:15.385Z" },
      { agentId: MIRA, ruleId: LANGUAGE, step: 3, reachedAt: "2026-12-06T14:21:08.158Z" },
      { agentId: EREN, ruleId: LANGUAGE, step: 3, reachedAt: "2026-12-06T14:22:05.612Z" },
    ]);
  });

  it("reports the step a span reached, counting turns before the span toward it", () => {
    // From 14:00, Juno's two turns before still count, so 14:16 is the third.
    expect(
      ownerRuleEscalations(
        replay,
        Date.parse("2026-12-06T14:00:00.000Z"),
        Date.parse("2026-12-06T14:20:00.000Z"),
      ),
    ).toEqual([
      { agentId: JUNO, ruleId: LANGUAGE, step: 3, reachedAt: "2026-12-06T14:16:15.385Z" },
      { agentId: MIRA, ruleId: LANGUAGE, step: 2, reachedAt: "2026-12-06T14:16:22.505Z" },
      { agentId: EREN, ruleId: LANGUAGE, step: 2, reachedAt: "2026-12-06T14:14:06.405Z" },
    ]);
    // Juno stood at the second step from 13:52, before this span, so another agent's turn in it is
    // no step of Juno's; Mira and Eren have one turn each in it.
    expect(
      ownerRuleEscalations(
        replay,
        Date.parse("2026-12-06T14:00:00.000Z"),
        Date.parse("2026-12-06T14:10:00.000Z"),
      ),
    ).toEqual([]);
  });

  it("puts a turn at a span's end in the next span only, as each day's report reads it", () => {
    const midnight = "2026-12-07T00:00:00.000Z";
    const turns = [
      entry("2026-12-06T23:00:00.000Z", JUNO, [violation(LANGUAGE, 0, "one")]),
      entry("2026-12-06T23:30:00.000Z", JUNO, [violation(LANGUAGE, 0, "two")]),
      entry(midnight, JUNO, [violation(LANGUAGE, 0, "three")]),
    ];
    const day = (start: string) =>
      ownerRuleEscalations(turns, Date.parse(start), Date.parse(start) + 24 * 3_600_000);
    expect(day("2026-12-06T00:00:00.000Z")).toEqual([
      { agentId: JUNO, ruleId: LANGUAGE, step: 2, reachedAt: "2026-12-06T23:30:00.000Z" },
    ]);
    expect(day(midnight)).toEqual([
      { agentId: JUNO, ruleId: LANGUAGE, step: 3, reachedAt: midnight },
    ]);
  });

  it("counts a turn once per rule, quoting its newest violation", () => {
    const [mira] = ownerRuleRepeats(
      replay.filter((item) => item.agentId === MIRA && item.at <= "2026-12-06T14:16:22.505Z"),
      new Date("2026-12-06T14:17:00.000Z"),
    );
    expect(mira).toMatchObject({ agentId: MIRA, ruleId: LANGUAGE, count: 2, step: 2 });
    expect(mira!.turns.map((turn) => turn.quote)).toEqual([
      "Checking the layout.",
      "Second English line.",
    ]);
  });

  it("counts what a held turn wrote after its hold on its own entry, never on the earlier one", () => {
    const earlier = entry("2026-12-06T10:00:00.000Z", EREN, [violation(LANGUAGE, 0, "One.")], {
      heldBy: "turn:later",
      afterHold: { status: "judged", violations: [violation(LANGUAGE, 0, "Two.")] },
    });
    const later = entry("2026-12-06T10:05:00.000Z", EREN, [], {
      turnKey: "turn:later",
      afterHold: { status: "judged", violations: [violation(LANGUAGE, 0, "Two.")] },
    });
    const [repeat] = ownerRuleRepeats([earlier, later], new Date("2026-12-06T11:00:00.000Z"));
    expect(repeat).toMatchObject({ count: 2, step: 2 });
    expect(repeat!.turns.map((turn) => [turn.turnKey, turn.quote])).toEqual([
      [earlier.turnKey, "One."],
      ["turn:later", "Two."],
    ]);
  });

  it("names the transcript range its quote was read from: the turn's, or its after-hold's", () => {
    const range = (path: string) => ({ path, start: 10, end: 20 });
    const earlier = entry("2026-12-06T10:00:00.000Z", EREN, [violation(LANGUAGE, 0, "One.")], {
      transcript: range("earlier.jsonl"),
      heldBy: "turn:later",
      afterHold: {
        status: "judged",
        violations: [violation(LANGUAGE, 0, "Two.")],
        transcript: range("earlier-after-hold.jsonl"),
      },
    });
    const later = entry("2026-12-06T10:05:00.000Z", EREN, [violation(LANGUAGE, 1, "Own.")], {
      turnKey: "turn:later",
      transcript: range("later.jsonl"),
      afterHold: {
        status: "judged",
        violations: [violation(LANGUAGE, 0, "Two.")],
        transcript: range("later-after-hold.jsonl"),
      },
    });
    const unread = entry("2026-12-06T10:10:00.000Z", EREN, [violation(LANGUAGE, 0, "Three.")]);
    const [repeat] = ownerRuleRepeats(
      [earlier, later, unread],
      new Date("2026-12-06T11:00:00.000Z"),
    );
    expect(repeat!.turns.map((turn) => [turn.quote, turn.transcript?.path ?? null])).toEqual([
      ["One.", "earlier.jsonl"],
      // The newest words of the later turn were written after its hold, in that stretch.
      ["Two.", "later-after-hold.jsonl"],
      ["Three.", null],
    ]);
  });

  it("leaves out sessions no agent ran, and turns outside the day before now", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const repeats = ownerRuleRepeats(
      [
        entry("2026-12-07T11:00:00.000Z", null, [violation(LANGUAGE, 0, "No agent.")]),
        entry("2026-12-07T11:00:00.000Z", null, [violation(LANGUAGE, 1, "No agent.")], {
          turnKey: "turn:none:2",
        }),
        entry("2026-12-06T11:59:59.999Z", JUNO, [violation(LANGUAGE, 0, "Too old.")]),
        entry("2026-12-06T12:00:00.000Z", JUNO, [violation(LANGUAGE, 0, "Just inside.")]),
        entry("2026-12-07T12:00:00.001Z", JUNO, [violation(LANGUAGE, 0, "Not yet.")]),
        entry("2026-12-07T11:00:00.000Z", JUNO, []),
      ],
      now,
    );
    expect(repeats).toHaveLength(1);
    expect(repeats[0]).toMatchObject({ agentId: JUNO, count: 1, step: 1 });
    expect(repeats[0]!.turns[0]!.quote).toBe("Just inside.");
  });

  it("gives each turn its own evidence though every check digest is the same", () => {
    const repeats = ownerRuleRepeats(replay, new Date("2026-12-06T14:31:00.000Z"));
    const digests = repeats.flatMap((repeat) => repeat.turns.map((turn) => turn.evidenceDigest));
    expect(new Set(digests).size).toBe(digests.length);
    for (const digest of digests) expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    const first = replay[1]!;
    // The quote is no part of the evidence, so a violation quoted otherwise keeps its digest.
    const requoted = { ...first.violations[0]!, quote: "changed" };
    expect(turnViolationEvidenceDigest(first.turnKey, first.violations[0]!)).toBe(
      turnViolationEvidenceDigest(first.turnKey, requoted),
    );
    for (const change of [
      { ruleId: RECONCILE },
      { kind: "action" as const },
      { index: 9 },
      { judgmentDigest: `sha256:${"d".repeat(64)}` },
      { checkDigest: `sha256:${"e".repeat(64)}` },
    ])
      expect(
        turnViolationEvidenceDigest(first.turnKey, { ...first.violations[0]!, ...change }),
      ).not.toBe(turnViolationEvidenceDigest(first.turnKey, first.violations[0]!));
  });

  it("names the step of a count", () => {
    expect([0, 1, 2, 3, 7].map(ownerRuleRepeatStep)).toEqual([1, 1, 2, 3, 3]);
  });
});
