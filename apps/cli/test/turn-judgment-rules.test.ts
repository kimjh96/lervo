import { describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { knowledgeRuleProfile } from "@lervo/repository-knowledge";
import { turnJudgmentTriggers } from "@lervo/repository-knowledge-runtime";

import {
  rulesSelectedBy,
  turnJudgmentRules,
  type TurnJudgmentRulePorts,
} from "../src/turn-judgment-rules.js";

const profile = (ruleId: string, scope: string) =>
  knowledgeRuleProfile(
    ruleId,
    `---\nlervo:\n  durableInstruction:\n    scope:\n${scope}\n---\n\n# ${ruleId}\n\nText of ${ruleId}.\n`,
    `sha256:${ruleId.padEnd(64, "0").slice(0, 64)}`,
  )!;
const assign = profile("rule_assign", "      actions: [assign]");
const pullRequest = profile("rule_pr", "      actions: [pull_request]");
const docs = profile("rule_docs", "      paths: [docs/**]");
const subject = (ruleId: string) => ({ ruleId, contentHash: `sha256:${ruleId}`, text: ruleId });

describe("the rules a turn selected (ADR-0738)", () => {
  it("selects a narrower rule by the turn's actions and writes, as delivery would", () => {
    const shell = (command: string) =>
      JSON.stringify({
        type: "assistant",
        message: {
          id: command,
          model: "m",
          content: [{ type: "tool_use", name: "Bash", input: { command } }],
        },
      });
    const triggers = turnJudgmentTriggers({
      reading: claudeKnowledge,
      transcript: {
        lines: [shell("lervo work assign --to agt_x --title t --done-when d")],
        end: 0,
        earlierNotRead: false,
      },
      executionRoot: "/repo",
    });
    expect(triggers).toContainEqual({ kind: "action", action: "assign" });
    expect(
      rulesSelectedBy([assign, pullRequest, docs], triggers).map((rule) => rule.ruleId),
    ).toEqual(["rule_assign"]);
    expect(
      rulesSelectedBy([assign, pullRequest, docs], [{ kind: "write", paths: ["docs/a.md"] }]).map(
        (rule) => rule.ruleId,
      ),
    ).toEqual(["rule_docs"]);
  });

  it("joins the rules for every action, the writes' rules, and the actions' rules, once each", async () => {
    const ports: TurnJudgmentRulePorts = {
      repositoryWide: async () => [subject("rule_c57d")],
      writesSelected: async () => ["rule_docs"],
      named: async ({ ruleIds, triggers }) => ({
        named: ruleIds.map(subject),
        scoped: triggers.length > 0 ? [subject("rule_assign"), subject("rule_docs")] : [],
      }),
    };
    const input = {
      evidenceRoot: "/repo",
      executionRoot: "/repo",
      provider: "claude" as const,
      providerSessionId: "s",
      now: new Date(),
    };
    const chosen = await turnJudgmentRules(
      { ...input, triggers: [{ kind: "action", action: "assign" }], include: ["rule_earlier"] },
      ports,
    );
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_assign",
      "rule_c57d",
      "rule_docs",
    ]);
    expect(chosen?.byId.has("rule_earlier")).toBe(true);
    // A turn is never judged against part of what it was given.
    expect(
      await turnJudgmentRules(input, { ...ports, repositoryWide: async () => null }),
    ).toBeNull();
  });
});
