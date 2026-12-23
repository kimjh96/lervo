import {
  ownerRuleJudgmentError,
  ownerRuleJudgmentErrorSummary,
  ownerRuleJudgmentErrorText,
  TURN_PROMISE_REQUIREMENT_ID,
} from "@lervo/repository-knowledge";
import type { TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import {
  formatRuleViolations,
  ruleViolationsReport,
} from "../src/knowledge-rule-violations-command.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { ownerRuleRepeatedItems } from "../src/owner-rule-repeat-attention.js";
import type { SendBackSummary } from "../src/rule-send-back-report.js";
import { ownerRuleViolatedItems } from "../src/turn-judgment-attention.js";

const RULE = "rule_c57d";
const SENT_BACK_ONLY = "rule_6521";
const now = new Date("2026-12-24T12:00:00.000Z");

const broke = (hour: number, ruleId: string): TurnJudgmentEntry => {
  const at = `2026-12-24T0${hour}:00:00.000Z`;
  return {
    turnKey: `turn:${ruleId}:${at}`,
    at,
    updatedAt: at,
    agentId: "agt_noel",
    sessionDigest: "sha256:s",
    turnDigest: `sha256:${at}`,
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    transcript: null,
    rules: [{ ruleId, contentHash: "sha256:r", result: "violated" }],
    violations: [
      {
        ruleId,
        kind: "message",
        index: 0,
        quote: "Now the diffs.",
        judgmentDigest: "sha256:j",
        checkDigest: "sha256:c",
      },
    ],
  };
};
const thrice = (ruleId: string) => [1, 2, 3].map((hour) => broke(hour, ruleId));
const sendBacks: SendBackSummary = {
  sessions: 1,
  unreadable: 0,
  states: { undelivered: 0, pending: 0, kept: 1, broken_again: 0 },
  unchecked: { stretches: 0, bytes: 0 },
  sendBacks: [
    {
      at: "2026-12-24T04:00:00.000Z",
      source: "line_check",
      ruleId: SENT_BACK_ONLY,
      quote: "Tests pass.",
      state: "kept",
    },
  ],
};
const report = (entries: TurnJudgmentEntry[], sent: SendBackSummary | null) =>
  ruleViolationsReport({
    entries,
    unrecorded: 0,
    since: new Date("2026-12-24T00:00:00.000Z"),
    agentId: null,
    now,
    countedRules: [],
    sendBacks: sent,
  });

describe("every count of confirmed violations says how often one is wrong (ADR-0922)", () => {
  it.each([RULE, TURN_PROMISE_REQUIREMENT_ID])("in both attention items of %s", (ruleId) => {
    const items = [
      ...ownerRuleViolatedItems(thrice(ruleId), now),
      ...ownerRuleRepeatedItems(thrice(ruleId), now, "store"),
    ];
    expect(items.map((item) => item.kind)).toEqual(["owner_rule_violated", "owner_rule_repeated"]);
    for (const item of items)
      expect(item.instruction).toContain(ownerRuleJudgmentErrorText(ruleId));
    const empty = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "complete", issues: [] },
      observedAt: now,
    });
    const text = formatOperatingAttention({ ...empty, items });
    expect(text.split(ownerRuleJudgmentErrorSummary(ruleId))).toHaveLength(3);
  });

  it("in the violations report, once per sentence, also for a rule only a send-back names", () => {
    const shown = report([...thrice(RULE), ...thrice(TURN_PROMISE_REQUIREMENT_ID)], sendBacks);
    expect(shown.judgmentErrors).toEqual({
      [SENT_BACK_ONLY]: ownerRuleJudgmentError(SENT_BACK_ONLY),
      [RULE]: ownerRuleJudgmentError(RULE),
      [TURN_PROMISE_REQUIREMENT_ID]: null,
    });
    const text = formatRuleViolations(shown);
    expect(text.split("\n").filter((line) => line.includes("confirmation"))).toEqual([
      `${ownerRuleJudgmentErrorText(TURN_PROMISE_REQUIREMENT_ID)} (${TURN_PROMISE_REQUIREMENT_ID})`,
      `${ownerRuleJudgmentErrorText(RULE)} (${SENT_BACK_ONLY}, ${RULE})`,
    ]);
  });

  it("says nothing of it where nothing was confirmed", () => {
    const shown = report([], null);
    expect(shown.judgmentErrors).toEqual({});
    expect(formatRuleViolations(shown)).not.toContain("confirmation");
  });
});
