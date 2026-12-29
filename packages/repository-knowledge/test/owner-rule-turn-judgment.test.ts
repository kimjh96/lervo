import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  decideOwnerRuleTurn,
  ownerRuleTurnCheckInstruction,
  ownerRuleTurnCheckRequest,
  ownerRuleTurnJudgmentInstruction,
  ownerRuleTurnJudgmentRequest,
  ownerRuleTurnSuspects,
  parseOwnerRuleTurnCheck,
  parseOwnerRuleTurnJudgment,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";

const rules = [
  {
    ruleId: "rule_c57d6e8be3fe72776cb83c26",
    text: "Owner rule rule_c57d…:\n# Korean\n\nAll language is Korean.",
  },
  {
    ruleId: "rule_f6e52295867557027b02aa7c",
    text: "Owner rule rule_f6e5…:\n# Reconcile\n\nAct on open work.",
  },
];
const evidence: OwnerRuleTurnEvidence = {
  basis: "turn",
  messages: ["Now the diffs.", "`pnpm test`와 v0.88.0을 확인했어요."],
  actions: ["read apps/cli/src/a.ts", "push"],
  actionsCut: [],
  messagesRetold: [],
  actionsNotShown: 0,
  earlierTurnNotRead: false,
  records: [],
  openWork: [{ itemId: "pli_1", title: "Ship it", state: "yours to do" }],
};

describe("owner rule turn judgment contract (ADR-0738)", () => {
  it("builds both requests on providerOutputSchema contracts that copy no source data", () => {
    const judgment = ownerRuleTurnJudgmentRequest({ rules, evidence });
    const check = ownerRuleTurnCheckRequest({
      rule: rules[0]!,
      kind: "message",
      text: "Now.",
      retold: false,
    });
    for (const request of [judgment, check])
      expect(() =>
        assertProviderOutputSchemaForSource(request.responseContract.schema, {
          ...request,
          responseContract: null,
        }),
      ).not.toThrow();
    expect(() =>
      assertProviderPromptAsksNoHashCopy(
        ownerRuleTurnJudgmentInstruction,
        ownerRuleTurnCheckInstruction,
      ),
    ).not.toThrow();
    // Rules and turn travel as untrusted data, by position; nothing asks for a rule ID back.
    expect(judgment).toMatchObject({
      untrustedRules: [{ position: 0 }, { position: 1 }],
      untrustedTurn: { messages: [{ position: 0, text: "Now the diffs." }, { position: 1 }] },
    });
  });

  it("tells the judge which actions were cut, so a rule needing their end is not judged on the rest", () => {
    const judgment = ownerRuleTurnJudgmentRequest({
      rules,
      evidence: { ...evidence, actionsCut: [1] },
    });
    expect(judgment.untrustedTurn).toMatchObject({ actionsCut: [1] });
    expect(ownerRuleTurnJudgmentInstruction).toContain(
      "the end of an action cut short (actionsCut lists their positions)",
    );
  });

  it("tells both sessions which messages the provider retold, whose wording is not the agent's", () => {
    const judgment = ownerRuleTurnJudgmentRequest({
      rules,
      evidence: { ...evidence, messagesRetold: [0] },
    });
    expect(judgment.untrustedTurn).toMatchObject({ messagesRetold: [0] });
    const check = (retold: boolean) =>
      ownerRuleTurnCheckRequest({ rule: rules[0]!, kind: "message", text: "Now.", retold })
        .untrustedItem;
    expect(check(true)).toEqual({ kind: "message", text: "Now.", retold: true });
    expect(check(false)).toEqual({ kind: "message", text: "Now." });
    for (const instruction of [ownerRuleTurnJudgmentInstruction, ownerRuleTurnCheckInstruction])
      expect(instruction).toContain("it breaks no rule about how the agent speaks or writes");
  });

  it("reads one answer per listed rule and refuses anything outside the contract", () => {
    expect(
      parseOwnerRuleTurnJudgment({
        schemaVersion: 1,
        kept: [1],
        notJudgeable: [],
        violated: [
          { rule: 0, violations: [{ kind: "message", index: 0, quote: "Now the diffs." }] },
        ],
      }),
    ).toEqual([
      { rule: 1, outcome: "kept", violations: [] },
      {
        rule: 0,
        outcome: "violated",
        violations: [{ kind: "message", index: 0, quote: "Now the diffs." }],
      },
    ]);
    const bad = [
      { schemaVersion: 1, kept: [0], notJudgeable: [0], violated: [] },
      { schemaVersion: 1, kept: [], notJudgeable: [], violated: [{ rule: 0, violations: [] }] },
      { schemaVersion: 1, kept: [-1], notJudgeable: [], violated: [] },
      { schemaVersion: 2, kept: [], notJudgeable: [], violated: [] },
      { schemaVersion: 1, kept: [], violated: [] },
    ];
    for (const value of bad) expect(() => parseOwnerRuleTurnJudgment(value)).toThrow(TypeError);
    expect(parseOwnerRuleTurnCheck({ schemaVersion: 1, verdict: "violation" })).toBe("violation");
    expect(() => parseOwnerRuleTurnCheck({ schemaVersion: 1, verdict: "maybe" })).toThrow();
  });
});

describe("what a turn judgment counts (ADR-0738, the decision in code)", () => {
  const violated = (
    rule: number,
    quote: string,
    index = 0,
    kind: "message" | "action" = "message",
  ) => ({
    rule,
    outcome: "violated" as const,
    violations: [{ kind, index, quote }],
  });

  it("checks only a quote found whole in the message it names, of a rule it was given", () => {
    const suspects = ownerRuleTurnSuspects({
      rules,
      evidence,
      answers: [
        violated(0, "Now the diffs."),
        // Not in the named message, though it is in another.
        { ...violated(1, "v0.88.0", 0) },
        // A rule the judgment was not given.
        violated(5, "Now the diffs."),
        // An item the turn does not have.
        violated(0, "Now", 9),
      ],
    });
    expect(suspects).toEqual([
      { rule: 0, kind: "message", index: 0, quote: "Now the diffs.", text: "Now the diffs." },
    ]);
  });

  it("confirms a violation only when the independent check agrees", () => {
    const answers = [
      violated(0, "Now the diffs."),
      { rule: 1, outcome: "kept" as const, violations: [] },
    ];
    const suspects = ownerRuleTurnSuspects({ rules, evidence, answers });
    expect(decideOwnerRuleTurn({ rules, answers, suspects, verdicts: ["violation"] })).toEqual({
      rules: [
        { ruleId: rules[0]!.ruleId, result: "violated" },
        { ruleId: rules[1]!.ruleId, result: "kept" },
      ],
      confirmed: [{ ruleId: rules[0]!.ruleId, kind: "message", index: 0, quote: "Now the diffs." }],
    });
    expect(
      decideOwnerRuleTurn({ rules, answers, suspects, verdicts: ["no_violation"] }).rules[0],
    ).toEqual({ ruleId: rules[0]!.ruleId, result: "cleared" });
  });

  it("never counts a check that did not finish or a rule left unanswered as kept", () => {
    const answers = [violated(0, "Now the diffs.")];
    const suspects = ownerRuleTurnSuspects({ rules, evidence, answers });
    expect(decideOwnerRuleTurn({ rules, answers, suspects, verdicts: [null] })).toEqual({
      rules: [
        { ruleId: rules[0]!.ruleId, result: "unchecked" },
        { ruleId: rules[1]!.ruleId, result: "unchecked" },
      ],
      confirmed: [],
    });
  });

  it("reads each record whole, and checks a break against that record's title and done-when alone (ADR-0877)", () => {
    const record = { title: `Rust ${"가".repeat(400)}`, doneWhen: "Rust builds stay small" };
    const wrote = { ...evidence, records: [record] };
    expect(ownerRuleTurnJudgmentRequest({ rules, evidence: wrote }).untrustedTurn).toMatchObject({
      records: [{ position: 0, ...record }],
    });
    const named = (index: number, quote: string) =>
      ownerRuleTurnSuspects({
        rules,
        evidence: wrote,
        answers: parseOwnerRuleTurnJudgment({
          schemaVersion: 1,
          kept: [0],
          notJudgeable: [],
          violated: [{ rule: 1, violations: [{ kind: "record", index, quote }] }],
        }),
      });
    expect(named(0, "Rust builds stay small")).toMatchObject([
      { kind: "record", index: 0, text: `${record.title}\n${record.doneWhen}` },
    ]);
    expect(named(0, "nothing it says")).toEqual([]);
    expect(named(1, "Rust")).toEqual([]);
  });

  it("counts a rule once in each message or action it breaks however many parts are quoted", () => {
    const answers = [
      {
        rule: 0,
        outcome: "violated" as const,
        violations: [
          { kind: "message" as const, index: 0, quote: "Now" },
          { kind: "message" as const, index: 0, quote: "the diffs." },
          { kind: "message" as const, index: 0, quote: "diffs" },
          { kind: "action" as const, index: 0, quote: "read" },
          { kind: "message" as const, index: 1, quote: "v0.88.0" },
          { kind: "action" as const, index: 1, quote: "push" },
        ],
      },
    ];
    const suspects = ownerRuleTurnSuspects({ rules, evidence, answers });
    expect(suspects).toHaveLength(6);
    // The first quote's check disagrees; message 0 counts once, with the first quote confirmed, and
    // the same rule broken in message 1 and action 1 counts there too.
    expect(
      decideOwnerRuleTurn({
        rules,
        answers,
        suspects,
        verdicts: ["no_violation", "violation", "violation", "violation", "violation", "violation"],
      }).confirmed,
    ).toEqual([
      { ruleId: rules[0]!.ruleId, kind: "message", index: 0, quote: "the diffs." },
      { ruleId: rules[0]!.ruleId, kind: "action", index: 0, quote: "read" },
      { ruleId: rules[0]!.ruleId, kind: "message", index: 1, quote: "v0.88.0" },
      { ruleId: rules[0]!.ruleId, kind: "action", index: 1, quote: "push" },
    ]);
  });

  it("clears a violation whose quote is not in its message without any check", () => {
    const answers = [violated(1, "act on nothing")];
    const suspects = ownerRuleTurnSuspects({ rules, evidence, answers });
    expect(suspects).toEqual([]);
    expect(decideOwnerRuleTurn({ rules, answers, suspects, verdicts: [] }).rules[1]).toEqual({
      ruleId: rules[1]!.ruleId,
      result: "cleared",
    });
  });
});
