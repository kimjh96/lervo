import { describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import {
  knowledgeRuleProfile,
  knowledgeRuleRepositoryWide,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPointKind,
} from "@lervo/repository-knowledge";
import { turnJudgmentScope } from "@lervo/repository-knowledge-runtime";

import { neverHeld } from "../src/turn-judgment-hold.js";
import {
  countedOnlyRuleIds,
  rulesSelectedBy,
  turnJudgmentRules,
  turnJudgmentSubjects,
  turnWordsRules,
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
        transcript: { lines },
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
  const ports = (delivered: string[], scoped: string[] = []): TurnJudgmentRulePorts => ({
    // Every rule here but rule_scoped has no narrower scope, so each is in the set for every
    // action; rule_scoped comes only where a call selects it by scope.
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
    named: async ({ ruleIds }) => ({ named: ruleIds.map(subject), scoped: scoped.map(subject) }),
    enforcement: async () =>
      new Map<string, KnowledgeRuleEnforcement | null>([
        ["rule_c57d", enforced("turn_words")],
        ["rule_3b62", enforced("tool_call")],
        ["rule_4506", enforced("tool_call", "turn_words")],
        ["rule_2996", enforced("review")],
        ["rule_0336", enforced()],
        ["rule_9e87", enforced("ci")],
        ["rule_new", null],
        ["rule_scoped", enforced("tool_call")],
      ]),
  });

  it("sends a turn_words rule every turn and a rule with only review, ci, or none never", async () => {
    const chosen = await turnJudgmentRules(input, ports([]));
    // A rule with no profile yet is sent as before, so none leaves the judge unplaced. With no
    // call and no write, nothing delivered a tool_call rule.
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual(["rule_c57d", "rule_new"]);
  });

  it("sends a tool_call rule with no narrower scope in any turn that made a call", async () => {
    // As rule_7f11, scoped to every action: delivery gave it to the command, so the judge reads it.
    // rule_4506 also has turn_words, and goes the same way.
    const chosen = await turnJudgmentRules({ ...input, everyRule: true }, ports([]));
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_3b62",
      "rule_4506",
      "rule_c57d",
      "rule_new",
    ]);
  });

  it("sends a tool_call rule with no narrower scope in a turn whose checked writes selected rules", async () => {
    const chosen = await turnJudgmentRules(input, ports(["rule_2996"]));
    expect(chosen?.selected.map((rule) => rule.ruleId)).toEqual([
      "rule_3b62",
      "rule_4506",
      "rule_c57d",
      "rule_new",
    ]);
  });

  it("sends a narrower tool_call rule only where a call or a checked write selected it", async () => {
    const unselected = await turnJudgmentRules({ ...input, everyRule: true }, ports([]));
    expect(unselected?.byId.has("rule_scoped")).toBe(false);
    const selected = await turnJudgmentRules(
      { ...input, everyRule: true },
      ports([], ["rule_scoped"]),
    );
    expect(selected?.selected.map((rule) => rule.ruleId)).toContain("rule_scoped");
    // A turn with no call whose checked write selected it: delivery gave it to that write.
    const written = await turnJudgmentRules(input, ports(["rule_scoped"]));
    expect(written?.selected.map((rule) => rule.ruleId)).toContain("rule_scoped");
  });

  it("sends a narrower rule judged in words in any turn that acted, since the session holds it (ADR-1050)", async () => {
    // As rule_d098, which governs assigning and has both points.
    const both = { ...assign, enforcement: enforced("tool_call", "turn_words") };
    const callOnly = { ...pullRequest, enforcement: enforced("tool_call") };
    const rules = [both, callOnly];
    const store: TurnJudgmentRulePorts = {
      repositoryWide: async () =>
        rules.filter(knowledgeRuleRepositoryWide).map(({ ruleId }) => subject(ruleId)),
      writesSelected: async () => [],
      named: async ({ triggers, everyRule }) => ({
        named: [],
        scoped: rulesSelectedBy(rules, triggers, everyRule).map(({ ruleId }) => subject(ruleId)),
      }),
      enforcement: async () => new Map(rules.map((rule) => [rule.ruleId, rule.enforcement])),
    };
    const judged = async (turn: Pick<Parameters<typeof turnJudgmentRules>[0], "triggers">) =>
      (await turnJudgmentRules({ ...input, ...turn }, store))?.selected.map((rule) => rule.ruleId);
    // The turn's only act is a write by a file tool that neither rule's scope selects.
    expect(await judged({ triggers: [{ kind: "write", paths: ["docs/a.md"] }] })).toEqual([
      "rule_assign",
    ]);
    // A turn that only spoke has no delivery a tool_call point could follow.
    expect(await judged({})).toEqual([]);
  });

  it("gives a line check each turn_words rule, whatever other point or narrower scope it has", async () => {
    // As rule_6521, which has both points: a line check runs beside a call, so no turn_words rule
    // waits for the turn's end (ADR-0852, section 4).
    const narrower: TurnJudgmentRulePorts = {
      ...ports([], ["rule_scoped", "rule_c0f3"]),
      enforcement: async () =>
        new Map([
          ...(await ports([]).enforcement(input))!,
          ["rule_c0f3", enforced("review", "turn_words")],
        ]),
    };
    const chosen = await turnWordsRules(input, narrower);
    expect(chosen?.map((rule) => rule.ruleId).sort()).toEqual([
      "rule_4506",
      "rule_c0f3",
      "rule_c57d",
    ]);
  });

  it("gives a line check no rules when the narrower ones cannot be read", async () => {
    expect(await turnWordsRules(input, { ...ports([]), named: async () => null })).toBeNull();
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
        enforcement: async () => null,
      },
    );
    const countedOnly = neverHeld(chosen!.byId);
    const at = { turn: { key: "t", part: "turn" as const }, path: null };
    expect(countedOnly({ ruleId: "rule_c57d", kind: "message" }, at)).toBe(true);
    expect(countedOnly({ ruleId: "rule_f6e5", kind: "message" }, at)).toBe(false);
  });
});
