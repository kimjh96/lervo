// ADR-0822: the rules placed in `every_reply` end a prompt answer in full and a tool answer by
// title; a rule with no title line is never shortened to nothing.
import { describe, expect, it } from "vitest";

import {
  EVERY_REPLY_RULE_TITLES_HEADING,
  EVERY_REPLY_RULES_HEADING,
  everyReplyEnding,
} from "../src/knowledge-every-reply-rules.js";
import type { RepositoryRuleSetRule } from "../src/knowledge-repository-rule-set.js";

const language: RepositoryRuleSetRule = {
  ruleId: `rule_${"a".repeat(24)}`,
  contentHash: "sha256:a",
  block: `Owner rule rule_${"a".repeat(24)}:\n# Conversation language is Korean\n\nAll language in the conversation is Korean.`,
  everyReply: true,
};
const untitled: RepositoryRuleSetRule = {
  ruleId: `rule_${"b".repeat(24)}`,
  contentHash: "sha256:b",
  block: `Owner rule rule_${"b".repeat(24)}:\nCarry work on until it is done.`,
  everyReply: true,
};
const narrower: RepositoryRuleSetRule = {
  ruleId: `rule_${"c".repeat(24)}`,
  contentHash: "sha256:c",
  block: `Owner rule rule_${"c".repeat(24)}:\n# Sign commits\n\nSign every commit.`,
};

describe("the ending of a prompt or tool answer", () => {
  it("carries each placed rule in full at a prompt", () => {
    expect(everyReplyEnding({ rules: [language, narrower] }, "full")?.text).toBe(
      `${EVERY_REPLY_RULES_HEADING}\n\n${language.block}`,
    );
  });

  it("carries each placed rule by ID and title at a tool answer", () => {
    expect(everyReplyEnding({ rules: [language, narrower] }, "titles")?.text).toBe(
      `${EVERY_REPLY_RULE_TITLES_HEADING}\n- ${language.ruleId}: Conversation language is Korean`,
    );
  });

  it("carries a rule with no title line in full in either form", () => {
    expect(everyReplyEnding({ rules: [language, untitled] }, "titles")?.text).toBe(
      `${EVERY_REPLY_RULE_TITLES_HEADING}\n- ${language.ruleId}: Conversation language is Korean\n${untitled.block}`,
    );
  });

  it("says the form it carries each rule in, so its record can (ADR-0853)", () => {
    const rules = [language, untitled, narrower];
    expect(everyReplyEnding({ rules }, "full")?.ruleForms).toEqual([
      { ruleId: language.ruleId, form: "full" },
      { ruleId: untitled.ruleId, form: "full" },
    ]);
    expect(everyReplyEnding({ rules }, "titles")?.ruleForms).toEqual([
      { ruleId: language.ruleId, form: "title" },
      { ruleId: untitled.ruleId, form: "full" },
    ]);
  });

  it("names each rule it carries in full by its text's hash, for the observer (ADR-0931)", () => {
    const rules = [language, untitled, narrower];
    const named = ({ ruleId, contentHash }: RepositoryRuleSetRule) => ({ ruleId, contentHash });
    expect(everyReplyEnding({ rules }, "full")?.fullRules).toEqual([
      named(language),
      named(untitled),
    ]);
    // A title is not the rule's text, so no transcript can show the rule by it.
    expect(everyReplyEnding({ rules }, "titles")?.fullRules).toEqual([named(untitled)]);
  });

  it("ends nothing when no rule is placed", () => {
    expect(everyReplyEnding({ rules: [narrower] }, "titles")).toBeNull();
    expect(everyReplyEnding({ rules: [] }, "full")).toBeNull();
  });
});
