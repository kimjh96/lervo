import { describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { knowledgeRuleProfile } from "@lervo/repository-knowledge";
import { turnJudgmentScope } from "@lervo/repository-knowledge-runtime";

import { languageRules } from "../src/turn-judgment-hold.js";
import {
  countedOnlyRuleIds,
  rulesSelectedBy,
  turnJudgmentRules,
  turnJudgmentSubjects,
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
const ade = profile("rule_ade", "      paths: [apps/ade/**]");
const subject = (ruleId: string) => ({ ruleId, contentHash: `sha256:${ruleId}`, text: ruleId });

describe("the rules a turn selected (ADR-0738)", () => {
  it("selects every narrower rule once the turn ran a command, and a path's rule by a file tool's writes (ADR-0808)", () => {
    const call = (name: string, input: unknown) =>
      JSON.stringify({
        type: "assistant",
        message: {
          id: JSON.stringify(input),
          model: "m",
          content: [{ type: "tool_use", name, input }],
        },
      });
    const scopeOf = (lines: string[]) =>
      turnJudgmentScope({
        reading: claudeKnowledge,
        transcript: { lines, end: 0, earlierNotRead: false },
        executionRoot: "/repo",
      });
    const selected = (scope: ReturnType<typeof scopeOf>) =>
      rulesSelectedBy([assign, pullRequest, docs, ade], scope.triggers, scope.everyRule).map(
        (rule) => rule.ruleId,
      );
    // A command may run any action and write any path, whatever program it names; the judge reads
    // whether it did. No path is read from its text, even one a program plainly writes.
    const review = scopeOf([call("Bash", { command: "./post-review.sh 7 | tee docs/review.md" })]);
    expect(review).toEqual({ everyRule: true, triggers: [] });
    expect(selected(review)).toEqual(["rule_assign", "rule_pr", "rule_docs", "rule_ade"]);
    const script = scopeOf([
      call("Bash", { command: `python3 -c "open('apps/ade/src/a.ts','w').write('x')"` }),
    ]);
    expect(selected(script)).toContain("rule_ade");
    // File tools run no action, so they select only by the paths they write.
    const files = scopeOf([
      call("Read", { file_path: "/repo/a.ts" }),
      call("Write", { file_path: "/repo/docs/a.md", content: "x" }),
    ]);
    expect(files).toEqual({
      everyRule: false,
      triggers: [{ kind: "write", paths: ["docs/a.md"] }],
    });
    expect(selected(files)).toEqual(["rule_docs"]);
  });

  it("joins the rules for every action, the writes' rules, and the actions' rules, once each", async () => {
    const ports: TurnJudgmentRulePorts = {
      repositoryWide: async () => [subject("rule_c57d")],
      writesSelected: async () => ["rule_docs"],
      named: async ({ ruleIds, triggers, everyRule }) => ({
        named: ruleIds.map(subject),
        scoped:
          everyRule || triggers.length > 0 ? [subject("rule_assign"), subject("rule_docs")] : [],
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
      { ...input, triggers: [{ kind: "write", paths: ["docs/a.md"] }], include: ["rule_earlier"] },
      ports,
    );
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_assign",
      "rule_c57d",
      "rule_docs",
    ]);
    expect(chosen?.byId.has("rule_earlier")).toBe(true);
    // A command alone, with no write and no earlier rule named, still reads the narrower rules.
    const command = await turnJudgmentRules(
      { ...input, everyRule: true },
      { ...ports, writesSelected: async () => [] },
    );
    expect(command?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_assign",
      "rule_c57d",
      "rule_docs",
    ]);
    // A turn is never judged against part of what it was given.
    expect(
      await turnJudgmentRules(input, { ...ports, repositoryWide: async () => null }),
    ).toBeNull();
  });
});

// ADR-0798: no enforcement point takes a rule from the turn judge. A rule the turn gave no occasion
// to break is judged kept, so judging every rule that applies adds no not_judgeable answer.
describe("the rules the judge reads (ADR-0798)", () => {
  const input = {
    evidenceRoot: "/repo",
    executionRoot: "/repo",
    provider: "claude" as const,
    providerSessionId: "s",
    now: new Date(),
  };
  const ports = (written: string[], scoped: string[] = []): TurnJudgmentRulePorts => ({
    repositoryWide: async () => ["rule_c57d", "rule_3b62", "rule_9e87"].map(subject),
    writesSelected: async () => written,
    named: async ({ ruleIds }) => ({ named: ruleIds.map(subject), scoped: scoped.map(subject) }),
  });

  it("judges every rule for every action in every turn, one that made no call included", async () => {
    for (const turn of [input, { ...input, everyRule: true }]) {
      const chosen = await turnJudgmentRules(turn, ports([]));
      expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
        "rule_3b62",
        "rule_9e87",
        "rule_c57d",
      ]);
    }
  });

  it("judges a narrower rule only where a call or a checked write selected it", async () => {
    const unselected = await turnJudgmentRules({ ...input, everyRule: true }, ports([]));
    expect(unselected?.byId.has("rule_scoped")).toBe(false);
    const selected = await turnJudgmentRules(
      { ...input, everyRule: true },
      ports([], ["rule_scoped"]),
    );
    expect(selected?.selected.map((rule) => rule.ruleId)).toContain("rule_scoped");
    // A turn with no call whose checked write selected it.
    const written = await turnJudgmentRules(input, ports(["rule_scoped"]));
    expect(written?.selected.map((rule) => rule.ruleId)).toContain("rule_scoped");
  });
});

// ADR-0770: a break of the rule that fixes the conversation language is counted, never held. The
// hold, the violations report, and the attention line all read that from the rules for every
// action, so the language a rule fixes must reach each of them.
describe("the rules whose breaks are counted only (ADR-0770)", () => {
  const set = [
    { ruleId: "rule_c57d", contentHash: "sha256:c57d", block: "Korean only.", fixedLanguage: "ko" },
    { ruleId: "rule_f6e5", contentHash: "sha256:f6e5", block: "Reconcile open work." },
  ];
  const input = { evidenceRoot: "/repo", executionRoot: "/repo", now: new Date() };

  it("keeps the language a rule for every action fixes, and only there", () => {
    expect(turnJudgmentSubjects(set)).toEqual([
      {
        ruleId: "rule_c57d",
        contentHash: "sha256:c57d",
        text: "Korean only.",
        fixedLanguage: "ko",
      },
      { ruleId: "rule_f6e5", contentHash: "sha256:f6e5", text: "Reconcile open work." },
    ]);
  });

  it("names the language rules for the report and the attention line, and null when unread", async () => {
    const wide = async () => turnJudgmentSubjects(set);
    expect(await countedOnlyRuleIds(input, { repositoryWide: wide })).toEqual(["rule_c57d"]);
    expect(await countedOnlyRuleIds(input, { repositoryWide: async () => null })).toBeNull();
    expect(
      await countedOnlyRuleIds(input, {
        repositoryWide: async () => {
          throw new Error("unreadable");
        },
      }),
    ).toBeNull();
  });

  it("gives the hold the same rules through the turn's selection", async () => {
    const chosen = await turnJudgmentRules(
      { ...input, provider: "claude", providerSessionId: "s" },
      {
        repositoryWide: async () => turnJudgmentSubjects(set),
        writesSelected: async () => [],
        named: async () => ({ named: [], scoped: [] }),
      },
    );
    const countedOnly = languageRules(chosen!.byId);
    expect(countedOnly("rule_c57d")).toBe(true);
    expect(countedOnly("rule_f6e5")).toBe(false);
  });
});
