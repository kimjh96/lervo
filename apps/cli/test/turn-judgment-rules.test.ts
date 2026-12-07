import { describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import {
  knowledgeRuleProfile,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPointKind,
} from "@lervo/repository-knowledge";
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
      enforcement: async () => null,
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

describe("the rules the judge reads (ADR-0743)", () => {
  const enforced = (...points: KnowledgeRuleEnforcementPointKind[]): KnowledgeRuleEnforcement => ({
    basedOn: `sha256:${"0".repeat(64)}`,
    points: points.map((point) => ({ point, check: point === "ci" ? "a test" : "" })),
    none: points.length === 0 ? "permission" : null,
    noMechanism: [],
    by: "owner",
    evidenceRefs: [],
    decidedAt: "2026-12-07T00:00:00.000Z",
  });
  const input = {
    evidenceRoot: "/repo",
    executionRoot: "/repo",
    provider: "claude" as const,
    providerSessionId: "s",
    now: new Date(),
  };
  const ports = (delivered: string[]): TurnJudgmentRulePorts => ({
    // Every rule comes in one set here, so each port stands alone; the profiles are as delivery
    // reads them, where an unscoped rule's tool_call point already reads no_mechanism, so a
    // tool_call rule here stands for one whose scope a call selects.
    repositoryWide: async () =>
      [
        "rule_c57d",
        "rule_3b62",
        "rule_4506",
        "rule_2996",
        "rule_0336",
        "rule_9e87",
        "rule_new",
      ].map(subject),
    writesSelected: async () => delivered,
    named: async ({ ruleIds }) => ({ named: ruleIds.map(subject), scoped: [] }),
    enforcement: async () =>
      new Map<string, KnowledgeRuleEnforcement | null>([
        ["rule_c57d", enforced("turn_words")],
        ["rule_3b62", enforced("tool_call")],
        ["rule_4506", enforced("tool_call", "turn_words")],
        ["rule_2996", enforced("review")],
        ["rule_0336", enforced()],
        ["rule_9e87", enforced("ci")],
        ["rule_new", null],
      ]),
  });

  it("sends a turn_words rule every turn and a rule with only review, ci, or none never", async () => {
    const chosen = await turnJudgmentRules(input, ports([]));
    // A rule with no profile yet is sent as before, so none leaves the judge unplaced.
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual(["rule_c57d", "rule_new"]);
  });

  it("sends a tool_call rule only in a turn whose calls or writes delivered it", async () => {
    // rule_4506 also has turn_words, and still goes only where its tool_call point delivered it.
    const chosen = await turnJudgmentRules(input, ports(["rule_3b62", "rule_4506", "rule_2996"]));
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_3b62",
      "rule_4506",
      "rule_c57d",
      "rule_new",
    ]);
  });

  it("sends every selected rule when the profiles cannot be read", async () => {
    const chosen = await turnJudgmentRules(input, {
      ...ports([]),
      enforcement: async () => {
        throw new Error("store locked");
      },
    });
    expect(chosen?.selected).toHaveLength(7);
  });
});
