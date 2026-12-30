import { describe, expect, it } from "vitest";

import { judgedTurnEntry, type TurnJudgmentEntry } from "../src/index.js";

const now = new Date("2026-12-06T16:36:07.866Z");
const violation = (
  ruleId: string,
  quote: string,
  index = 17,
  kind: "message" | "action" = "message",
) => ({
  ruleId,
  kind,
  index,
  quote,
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
});
const rules = [
  { ruleId: "rule_c57d", contentHash: "sha256:c57d" },
  { ruleId: "rule_f6e5", contentHash: "sha256:f6e5" },
];
// A turn its first `Stop` held for rule_c57d, whose check of rule_f6e5 did not finish.
const held: TurnJudgmentEntry = {
  turnKey: "sha256:turn",
  at: "2026-12-06T15:46:03.812Z",
  updatedAt: "2026-12-06T15:46:20.000Z",
  agentId: "agt_noel",
  sessionDigest: "sha256:s",
  turnDigest: "sha256:t",
  provider: "claude",
  judge: { provider: "claude", model: "haiku" },
  status: "unchecked",
  reason: "check_unfinished",
  basis: "turn",
  rules: [
    { ruleId: "rule_c57d", contentHash: "sha256:c57d", result: "violated" },
    { ruleId: "rule_f6e5", contentHash: "sha256:f6e5", result: "unchecked" },
  ],
  violations: [violation("rule_c57d", "No failures yet.")],
  transcript: { path: "/t.jsonl", start: 0, end: 10 },
  held: true,
  heldFor: ["rule_c57d"],
};
const judge = { provider: "claude", model: "haiku" };

describe("a judgment of a turn an earlier judgment confirmed a violation in (ADR-0738)", () => {
  it("keeps the confirmed violation of each rule it did not finish", () => {
    const again = judgedTurnEntry(
      held,
      rules,
      {
        judgment: {
          status: "judged",
          rules: [
            { ruleId: "rule_c57d", result: "unchecked" },
            { ruleId: "rule_f6e5", result: "unchecked" },
          ],
          violations: [],
          promises: [],
          places: null,
        },
        end: 12,
        basis: "turn",
      },
      judge,
      now,
    );
    expect(again).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      held: true,
      heldFor: ["rule_c57d"],
      rules: [
        { ruleId: "rule_c57d", result: "violated" },
        { ruleId: "rule_f6e5", result: "unchecked" },
      ],
      violations: [{ ruleId: "rule_c57d", quote: "No failures yet." }],
    });
  });

  it("keeps it when the judgment itself did not finish", () => {
    const again = judgedTurnEntry(
      held,
      rules,
      { judgment: { status: "unchecked", reason: "timeout" }, end: null, basis: "turn" },
      judge,
      now,
    );
    expect(again).toMatchObject({
      status: "unchecked",
      reason: "timeout",
      rules: [
        { ruleId: "rule_c57d", result: "violated" },
        { ruleId: "rule_f6e5", result: "unchecked" },
      ],
      violations: [{ ruleId: "rule_c57d" }],
    });
  });

  it.each(["kept", "cleared", "not_judgeable"] as const)(
    "keeps it when a finished judgment answers %s for the rule",
    (answer) => {
      const again = judgedTurnEntry(
        held,
        rules,
        {
          judgment: {
            status: "judged",
            rules: [
              { ruleId: "rule_c57d", result: answer },
              { ruleId: "rule_f6e5", result: "kept" },
            ],
            violations: [],
            promises: [],
            places: null,
          },
          end: 12,
          basis: "turn",
        },
        judge,
        now,
      );
      expect(again).toMatchObject({
        status: "judged",
        held: true,
        rules: [
          { ruleId: "rule_c57d", result: "violated" },
          { ruleId: "rule_f6e5", result: "kept" },
        ],
        violations: [{ ruleId: "rule_c57d", quote: "No failures yet." }],
      });
    },
  );

  it("adds what a finished judgment confirms beside it, once", () => {
    const again = judgedTurnEntry(
      held,
      rules,
      {
        judgment: {
          status: "judged",
          rules: [
            { ruleId: "rule_c57d", result: "violated" },
            { ruleId: "rule_f6e5", result: "kept" },
          ],
          violations: [
            violation("rule_c57d", "No failures yet."),
            violation("rule_c57d", "Only shard 4/4 runs.", 18),
          ],
          promises: [],
          places: null,
        },
        end: 12,
        basis: "turn",
      },
      judge,
      now,
    );
    expect(again.status).toBe("judged");
    expect(again.violations.map((item) => item.quote)).toEqual([
      "No failures yet.",
      "Only shard 4/4 runs.",
    ]);
  });

  /** A finished judgment of the held turn that confirms `confirmed` for the rules. */
  const confirmedAgain = (confirmed: ReturnType<typeof violation>) =>
    judgedTurnEntry(
      held,
      rules,
      {
        judgment: {
          status: "judged",
          rules: [
            { ruleId: "rule_c57d", result: "violated" },
            { ruleId: "rule_f6e5", result: confirmed.ruleId === "rule_f6e5" ? "violated" : "kept" },
          ],
          violations: [confirmed],
          promises: [],
          places: null,
        },
        end: 12,
        basis: "turn",
      },
      judge,
      now,
    );

  it("counts a message confirmed again by another part of it once", () => {
    // The quote is the part of message 17 the model chose; a later judgment may choose another.
    const again = confirmedAgain(violation("rule_c57d", "No failures"));
    expect(again.violations).toEqual([violation("rule_c57d", "No failures yet.")]);
  });

  it.each([
    ["another message", violation("rule_c57d", "No failures yet.", 18)],
    ["an action at the same position", violation("rule_c57d", "No failures yet.", 17, "action")],
    ["another rule", violation("rule_f6e5", "No failures yet.")],
  ])("counts the same words in %s apart", (_case, confirmed) => {
    expect(confirmedAgain(confirmed).violations).toEqual([
      violation("rule_c57d", "No failures yet."),
      confirmed,
    ]);
  });
});
