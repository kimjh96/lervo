import { describe, expect, it } from "vitest";

import {
  correctionToJudge,
  heldRuleIds,
  namedCorrections,
  rejudgedAfterHold,
} from "../src/owner-rule-turn-correction.js";
import type {
  TurnJudgmentAfterHold,
  TurnJudgmentEntry,
  TurnJudgmentViolation,
} from "../src/owner-rule-turn-judgments.js";
import { rulesJudgedAgain } from "../src/owner-rule-turn-rejudge-cycle.js";

const violation = (
  ruleId: string,
  kind: TurnJudgmentViolation["kind"],
  index: number,
  quote = `${ruleId} ${kind} ${index}`,
): TurnJudgmentViolation => ({
  ruleId,
  kind,
  index,
  quote,
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
});

const entry = (turnKey: string, fields: Partial<TurnJudgmentEntry> = {}): TurnJudgmentEntry => ({
  turnKey,
  at: "2026-12-06T12:00:00.000Z",
  updatedAt: "2026-12-06T12:00:00.000Z",
  agentId: null,
  sessionDigest: "s",
  turnDigest: "d",
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [],
  transcript: null,
  ...fields,
});

const stretch = { path: "/s.jsonl", start: 10, end: 20 };

describe("a held turn's correction (ADR-0764)", () => {
  it("adds each message or action a later judgment confirms once, and keeps what was confirmed", () => {
    const previous: TurnJudgmentAfterHold = {
      status: "unchecked",
      reason: "check_unfinished",
      violations: [violation("rule_a", "message", 1, "first quote")],
      heldBy: "t10",
      transcript: stretch,
      at: "2026-12-06T12:00:00.000Z",
      residentAttempts: 1,
    };
    const again = rejudgedAfterHold(previous, {
      status: "judged",
      violations: [
        violation("rule_a", "message", 1, "same words, quoted again"),
        // Each differs from the confirmed one in one part of what names it.
        violation("rule_b", "message", 1),
        violation("rule_a", "action", 1),
        violation("rule_a", "message", 0),
      ],
    });
    expect(again).toEqual({
      status: "judged",
      violations: [
        violation("rule_a", "message", 1, "first quote"),
        violation("rule_b", "message", 1),
        violation("rule_a", "action", 1),
        violation("rule_a", "message", 0),
      ],
      heldBy: "t10",
      transcript: stretch,
      at: "2026-12-06T12:00:00.000Z",
      residentAttempts: 1,
    });
    expect(
      rejudgedAfterHold(previous, { status: "unchecked", reason: "timeout", violations: [] }),
    ).toMatchObject({ status: "unchecked", reason: "timeout" });
  });

  it("judges again only a holding turn's own unchecked correction that records its stretch", () => {
    const own = {
      status: "unchecked" as const,
      reason: "timeout" as const,
      violations: [],
      transcript: stretch,
      at: "2026-12-06T12:01:00.000Z",
    };
    expect(correctionToJudge(entry("t9", { afterHold: own }))).toEqual(own);
    expect(correctionToJudge(entry("t9"))).toBeNull();
    expect(correctionToJudge(entry("t9", { afterHold: { ...own, status: "judged" } }))).toBeNull();
    const { transcript: _transcript, ...unread } = own;
    expect(correctionToJudge(entry("t9", { afterHold: unread }))).toBeNull();
    const { at: _at, ...untimed } = own;
    expect(correctionToJudge(entry("t9", { afterHold: untimed }))).toBeNull();
  });

  it("names the rules and the unchecked entries of one hold only", () => {
    const unchecked = { status: "unchecked" as const, violations: [] };
    const entries = [
      entry("t1", { heldBy: "t9", violations: [violation("rule_a", "message", 0)] }),
      entry("t2", {
        violations: [violation("rule_x", "message", 0)],
        afterHold: { ...unchecked, heldBy: "t9", violations: [violation("rule_b", "action", 0)] },
      }),
      entry("t3", { heldBy: "t8", violations: [violation("rule_c", "message", 0)] }),
      entry("t4", { heldBy: "t9", violations: [violation("rule_a", "action", 2)] }),
      entry("t5", { afterHold: { ...unchecked, by: "t9" } }),
      entry("t6", { afterHold: { status: "judged", violations: [], by: "t9" } }),
      entry("t7", { afterHold: { ...unchecked, by: "t8" } }),
    ];
    expect(heldRuleIds(entries, "t9")).toEqual(["rule_a", "rule_b"]);
    expect(namedCorrections(entries, "t9").map((item) => item.turnKey)).toEqual(["t5"]);
  });

  it("judges a correction against the turn's rules and those its hold named", () => {
    const unscoped = { paths: [], roles: [], phases: [], actions: [] };
    const rule = (ruleId: string, fields: Record<string, unknown> = {}) =>
      ({ ruleId, state: "active", scope: unscoped, ...fields }) as unknown as Parameters<
        typeof rulesJudgedAgain
      >[0][number];
    const rules = [
      rule("rule_wide"),
      rule("rule_scoped", { scope: { ...unscoped, paths: ["apps/**"] } }),
      rule("rule_retired", { state: "retired" }),
    ];
    const ids = (recorded: string[], also: string[], acted = false) =>
      rulesJudgedAgain(
        rules,
        { rules: recorded.map((ruleId) => ({ ruleId, contentHash: "h", result: "kept" })) },
        also,
        acted,
      ).map((item) => item.ruleId);
    expect(ids([], [])).toEqual(["rule_wide"]);
    expect(ids([], ["rule_scoped"])).toEqual(["rule_wide", "rule_scoped"]);
    expect(ids(["rule_scoped"], [])).toEqual(["rule_scoped"]);
    expect(ids(["rule_scoped"], ["rule_retired"])).toEqual(["rule_scoped", "rule_retired"]);
  });

  it("judges a turn that recorded no rule against the rules its Stop would have sent (ADR-0798)", () => {
    const unscoped = { paths: [], roles: [], phases: [], actions: [] };
    const profiled = (ruleId: string, points: { point: string; check: string }[]) =>
      ({
        ruleId,
        state: "active",
        scope: unscoped,
        enforcement: { points, none: null, noMechanism: [] },
      }) as unknown as Parameters<typeof rulesJudgedAgain>[0][number];
    const rules = [
      profiled("rule_words", [{ point: "turn_words", check: "" }]),
      profiled("rule_review", [{ point: "review", check: "" }]),
      profiled("rule_call", [{ point: "tool_call", check: "lervo work assign" }]),
    ];
    const ids = (recorded: string[], also: string[], acted: boolean) =>
      rulesJudgedAgain(
        rules,
        { rules: recorded.map((ruleId) => ({ ruleId, contentHash: "h", result: "kept" })) },
        also,
        acted,
      ).map((item) => item.ruleId);
    // A review-only rule is never the judge's; a tool_call rule only once a call delivered it.
    expect(ids([], [], false)).toEqual(["rule_words"]);
    expect(ids([], [], true)).toEqual(["rule_words", "rule_call"]);
    // What the turn recorded, and what a hold named, are judged as they were.
    expect(ids(["rule_review"], [], false)).toEqual(["rule_review"]);
    expect(ids([], ["rule_review"], false)).toEqual(["rule_words", "rule_review"]);
  });
});
