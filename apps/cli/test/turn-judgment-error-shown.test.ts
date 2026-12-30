import {
  OWNER_RULE_JUDGMENT_ERROR_SAMPLE,
  OWNER_RULE_JUDGMENT_ERROR_SUMMARY,
  OWNER_RULE_JUDGMENT_ERROR_TEXT,
  TURN_PROMISE_REQUIREMENT_ID,
} from "@lervo/repository-knowledge";
import { ownerRuleDayReport, type TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { formatOwnerRuleDayReport } from "../src/knowledge-rule-enforcement-command.js";
import { formatRuleViolations, ruleViolationsReport } from "../src/rule-violations-report.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { ownerRuleRepeatedItems } from "../src/owner-rule-repeat-attention.js";
import type { SendBackSummary } from "../src/rule-send-back-report.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";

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
  states: { undelivered: 0, pending: 0, kept: 1, broken_again: 0, rule_ended: 0, covered: 0 },
  unchecked: { stretches: 0, bytes: 0 },
  retold: { messages: 0, sessionsNotCounted: 0 },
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
    standing: () => "in_force",
  });

describe("every count of confirmed violations says how often one is wrong (ADR-0924)", () => {
  it.each([RULE, TURN_PROMISE_REQUIREMENT_ID])("in both attention items of %s", (ruleId) => {
    const items = [
      ...ownerRuleViolatedItems(thrice(ruleId), now, [], { records: [], unreadable: 0 }),
      ...ownerRuleRepeatedItems(thrice(ruleId), now, "store"),
    ];
    expect(items.map((item) => item.kind)).toEqual(["owner_rule_violated", "owner_rule_repeated"]);
    for (const item of items) expect(item.instruction).toContain(OWNER_RULE_JUDGMENT_ERROR_TEXT);
    const empty = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "complete", issues: [] },
      observedAt: now,
    });
    const text = formatOperatingAttention({ ...empty, items });
    expect(text.split(OWNER_RULE_JUDGMENT_ERROR_SUMMARY)).toHaveLength(3);
  });

  it.each([
    ["confirmed violations", thrice(RULE), null],
    ["only a send-back", [], sendBacks],
  ])("once in the violations report, with %s", (_what, entries, sent) => {
    const shown = report(entries, sent);
    expect(shown.judgmentErrorSample).toEqual(OWNER_RULE_JUDGMENT_ERROR_SAMPLE);
    expect(formatRuleViolations(shown).split(OWNER_RULE_JUDGMENT_ERROR_TEXT)).toHaveLength(2);
  });

  it("once in the day's rule report", () => {
    const day = (entries: TurnJudgmentEntry[]) =>
      formatOwnerRuleDayReport(
        ownerRuleDayReport({
          day: "2026-12-24",
          entries,
          rules: [],
          unreadable: [],
          pointResults: { results: [], skipped: 0 },
          now,
        }),
      );
    const text = day([...thrice(RULE), ...thrice(SENT_BACK_ONLY)]);
    expect(text).toContain("violated 3");
    expect(text.split(OWNER_RULE_JUDGMENT_ERROR_TEXT)).toHaveLength(2);
    expect(day([])).not.toContain(OWNER_RULE_JUDGMENT_ERROR_TEXT);
    // An agent's own instructions are counted apart from the rules, under the same words.
    const own = day(thrice("agent_instruction:agt_noel:ain_1"));
    expect(own).toContain("agt_noel: broken in 3 of 3 turns given them");
    expect(own.split(OWNER_RULE_JUDGMENT_ERROR_TEXT)).toHaveLength(2);
  });

  it("says nothing of it in the violations report where nothing was confirmed", () => {
    expect(formatRuleViolations(report([], null))).not.toContain(OWNER_RULE_JUDGMENT_ERROR_TEXT);
  });
});
