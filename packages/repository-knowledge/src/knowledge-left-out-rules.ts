// The rules reads of a context named only, for space, brought by a later part of the same answer or
// by the next answers (delivery, "What a read left out"; ADR-1196). They hold no call.
import { titleLine } from "./knowledge-delivery-lines.js";
import {
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
} from "./knowledge-repository-rule-set.js";
import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import { knowledgeRuleDeliveredToken } from "./knowledge-rule-told-parts.js";

const LEFT_OUT_HEADING =
  "These rules cover files you looked at; an earlier answer had no room for them.";

export interface LeftOutRulesDelivery {
  /** The rules that fit, or an empty text when none does. */
  text: string;
  /** The rules whose full text is in `text`. */
  loadedRuleIds: string[];
  /** The rules `text` shows by a title line: dormant or `reference` rules. */
  titleRuleIds: string[];
  /** What the context holds of the rules in `text`, for its delivered set. */
  delivered: Record<string, string>;
  /** The rules still to come, in the order they were left out. */
  leftOut: string[];
}

/**
 * Brings as many of `leftOut` as fit in `room`, the first left out first; one that does not fit
 * waits and lets a shorter one pass. A rule the context received meanwhile, one that is no longer
 * in force, and one that now applies to every action, which every delivery brings, wait no longer.
 */
export function deliverLeftOutRules(input: {
  rules: readonly KnowledgeRuleProfile[];
  leftOut: readonly string[];
  delivered: Readonly<Record<string, string>>;
  room: number;
}): LeftOutRulesDelivery {
  const byId = new Map(input.rules.map((rule) => [rule.ruleId, rule]));
  const waiting = [...new Set(input.leftOut)].flatMap((ruleId) => {
    const rule = byId.get(ruleId);
    return rule === undefined ||
      rule.state === "superseded" ||
      rule.state === "retired" ||
      knowledgeRuleRepositoryWide(rule) ||
      input.delivered[ruleId] === knowledgeRuleDeliveredToken(rule)
      ? []
      : [rule];
  });
  const parts = [LEFT_OUT_HEADING];
  const given: LeftOutRulesDelivery = {
    text: "",
    loadedRuleIds: [],
    titleRuleIds: [],
    delivered: {},
    leftOut: [],
  };
  for (const rule of waiting) {
    const byTitle = rule.state === "dormant" || rule.weight === "reference";
    const block = byTitle ? titleLine(rule) : knowledgeRuleBlock(rule);
    if ([...parts, block].join("\n\n").length > input.room) {
      given.leftOut.push(rule.ruleId);
      continue;
    }
    parts.push(block);
    (byTitle ? given.titleRuleIds : given.loadedRuleIds).push(rule.ruleId);
    given.delivered[rule.ruleId] = knowledgeRuleDeliveredToken(rule);
  }
  return parts.length === 1 ? given : { ...given, text: parts.join("\n\n") };
}
