import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import type { ChosenDelivery } from "../src/terminal-call-steps.js";
import { firstEntryGiven } from "../src/terminal-given-entry.js";
import type { SessionMemory } from "../src/terminal-memory-delivery.js";

const rule = (ruleId: string) => ({ ruleId, title: `Title ${ruleId}`, contentHash: `h-${ruleId}` });
const rules = { rules: [rule("rule_a"), rule("rule_b")] } as unknown as Pick<
  DeliverableKnowledgeRules,
  "rules"
>;
const memory = {
  entries: [{ itemId: "memory_a", contentHash: "h-memory", entry: { subject: "area/lesson" } }],
} as unknown as Pick<SessionMemory, "entries">;
const lessonAs = (form: "text" | "subject") => [
  { itemId: "memory_a", contentHash: "h-memory", form },
];
const step = (call: object, delivery: object) =>
  ({ call, delivery: { loadedRuleIds: [], ...delivery } }) as unknown as ChosenDelivery;

const write = { kind: "write", paths: ["a"] };
const commit = { kind: "action", action: "commit" };
const LESSON = { kind: "lesson", id: "memory_a", title: "area/lesson", contentHash: "h-memory" };

describe("the text a call's answer gave in full (ADR-0974)", () => {
  it.each<[string, ChosenDelivery[], object | null]>([
    [
      "the first rule of a step, before its lessons",
      [step(write, { loadedRuleIds: ["rule_b", "rule_a"], observedMemory: lessonAs("text") })],
      { kind: "rule", id: "rule_b", title: "Title rule_b", contentHash: "h-rule_b" },
    ],
    [
      "a lesson of a step with no rule",
      [step(commit, { observedMemory: lessonAs("text") })],
      LESSON,
    ],
    [
      "the later step's text when the first gave none",
      [step(write, {}), step(commit, { observedMemory: lessonAs("text") })],
      LESSON,
    ],
    [
      "no lesson named by its subject",
      [step(commit, { observedMemory: lessonAs("subject") })],
      null,
    ],
    [
      "nothing of a read",
      [step({ kind: "read", paths: ["a"] }, { loadedRuleIds: ["rule_a"] })],
      null,
    ],
    [
      "nothing of a call that only may write",
      [step({ ...write, possible: true }, { loadedRuleIds: ["rule_a"] })],
      null,
    ],
    ["no rule whose text is unknown", [step(write, { loadedRuleIds: ["rule_z"] })], null],
  ])("is %s", (_name, chosen, expected) => {
    expect(firstEntryGiven(chosen, rules, memory)).toEqual(expected);
  });
});
